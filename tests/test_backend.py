import json
import logging
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from fake_deck import ACPI, AMD, BAT, CPU, EC, NVME, FakeClock, FakeDeck, FakeSystemd
from deck_command.config import DEFAULTS, STEAM, Config, clean_appid
from deck_command.engine import Engine
from deck_command.fan import GUARD, MAX_RPM, OFF_RPM, SERVICE, TEMPS, Fan, clean_points, curve_rpm
from deck_command.games import BACKUP, Games

LOG = logging.getLogger("test")
LOG.addHandler(logging.NullHandler())
LOG.propagate = False
AC = "sys/class/power_supply/ACAD/online"


class Base(unittest.IsolatedAsyncioTestCase):
    board, epp = "Jupiter", True

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.hw = FakeDeck(os.path.join(self.tmp, "root"), self.board, self.epp)
        self.sd, self.clock, self.toasts = FakeSystemd(), FakeClock(), []
        self.build()

    def build(self):
        self.cfg = Config(os.path.join(self.tmp, "cfg", "settings.json"))
        self.fan = Fan(self.hw, self.sd, self.tmp, self.clock.awake)

        async def notify(*a):
            self.toasts.append(a)
        self.eng = Engine(self.hw, self.cfg, self.fan, self.tmp, LOG, notify, self.clock)

    async def run_for(self, seconds, step=5):
        for _ in range(int(seconds / step)):
            self.clock.t += step
            await self.eng.tick()

    def profile(self, **values):
        return self.cfg.save_profile(None, {"name": "Test", **values})


class Profiles(Base):
    async def test_default_install_writes_nothing(self):
        await self.run_for(60)
        self.assertEqual(self.hw.log, [])
        self.assertEqual(self.sd.calls, [])

    async def test_every_builtin_applies_and_restores_exactly(self):
        before = self.hw.stats()
        for pid in DEFAULTS["profiles"]:
            self.cfg.set_default(pid)
            await self.eng.refresh()
            self.assertEqual(self.eng.errors, [], pid)
            want = self.cfg.data["profiles"][pid]
            if want["tdp"]:
                self.assertEqual(self.hw.get_tdp_raw(), [want["tdp"] * 10**6] * 2)
            if want["gpu_max"]:
                self.assertEqual(self.hw.get_gpu_range(), [want["gpu_min"], want["gpu_max"]])
        await self.eng.release()
        self.assertEqual(self.hw.stats(), before)

    async def test_all_fields_round_trip(self):
        before = self.hw.stats()
        self.cfg.set_default(self.profile(tdp=7, gpu_min=400, gpu_max=900, boost=False, smt=False, cpu_max=2000,
                                          governor="performance", epp="power"))
        await self.eng.refresh()
        self.assertEqual(self.eng.errors, [])
        # epp is skipped on purpose: the performance governor rejects it
        self.assertEqual(self.hw.stats(), ([7000000] * 2, "manual", [400, 900], False, False, "performance",
                                           "balance_performance", "2000000"))
        self.cfg.set_default(STEAM)
        await self.eng.refresh()
        self.assertEqual(self.hw.stats(), before)

    async def test_restores_steams_own_values_not_factory_ones(self):
        self.hw.set_tdp(8)
        self.hw.set_gpu_range(700, 700)
        self.cfg.set_default("performance")
        await self.eng.refresh()
        self.assertEqual(self.hw.get_tdp(), 15)
        await self.eng.release()
        self.assertEqual((self.hw.get_tdp(), self.hw.get_gpu_level(), self.hw.get_gpu_range()), (8, "manual", [700, 700]))

    async def test_crash_then_restart_still_knows_the_originals(self):
        before = self.hw.stats()
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.build()  # a new process without any cleanup
        await self.eng.refresh()
        await self.eng.release()
        self.assertEqual(self.hw.stats(), before)

    async def test_hold_reapplies_after_steam_changes_values(self):
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.hw.set_tdp(15)
        await self.run_for(10)
        self.assertEqual(self.hw.get_tdp(), 5)
        self.cfg.set_automation({"hold": False})
        self.hw.set_tdp(12)
        await self.run_for(10)
        self.assertEqual(self.hw.get_tdp(), 12)

    async def test_steady_state_does_not_rewrite(self):
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.hw.log.clear()
        await self.run_for(120)
        self.assertEqual(self.hw.log, [])

    async def test_resume_reapplies(self):
        self.cfg.set_default("eco")
        await self.run_for(10)
        self.hw.log.clear()
        self.clock.suspended += 3600
        await self.run_for(5)
        self.assertIn(("power1_cap", "5000000"), self.hw.log)

    async def test_priority_low_battery_game_charger_default(self):
        self.cfg.set_automation({"ac_profile": "performance", "low_profile": "eco", "low_percent": 20})
        self.cfg.set_game("570", "Dota 2", "emulation")
        await self.eng.refresh()
        self.assertEqual(self.eng.active, STEAM)
        self.hw.put(AC, 1)
        await self.run_for(5)
        self.assertEqual((self.eng.active, self.eng.reason), ("performance", "charger"))
        await self.eng.set_game("570", "Dota 2")
        self.assertEqual((self.eng.active, self.eng.reason), ("emulation", "game"))
        self.hw.put(f"{BAT}/capacity", 15)
        await self.run_for(5)
        self.assertEqual(self.eng.active, "emulation", "low battery must not trigger while plugged in")
        self.hw.put(AC, 0)
        await self.run_for(5)
        self.assertEqual((self.eng.active, self.eng.reason), ("eco", "low_battery"))
        self.assertEqual([t[1] for t in self.toasts], ["charger", "game", "low_battery"])

    async def test_master_switch_releases_everything(self):
        before = self.hw.stats()
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.cfg.data["enabled"] = False
        await self.eng.refresh(force=True)
        self.assertEqual(self.hw.stats(), before)


class OlderKernel(Base):
    epp = False

    async def test_missing_controls_are_skipped_quietly(self):
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.assertEqual(self.eng.errors, [])
        self.assertEqual(self.hw.capabilities()["epps"], [])

    async def test_hardware_write_errors_are_reported(self):
        self.cfg.set_default(self.profile(governor="nonsense", tdp=6))
        os.remove(self.hw.path(f"{CPU}/cpufreq/policy5/scaling_governor"))
        await self.eng.refresh()
        self.assertEqual(len(self.eng.errors), 1)
        self.assertEqual(self.hw.get_tdp(), 6, "one failure must not block the rest")


class Fans(Base):
    async def start(self, curve="quiet"):
        self.cfg.set_default(self.profile(fan=curve))
        await self.eng.refresh()

    def heat(self, celsius):
        self.hw.put(f"{AMD}/temp1_input", celsius * 1000)

    def target(self):
        return int(self.hw.read(f"{EC}/fan1_target"))

    async def test_takeover_and_handback(self):
        await self.start()
        self.assertNotIn(SERVICE, self.sd.active)
        self.assertIn(f"{GUARD}.service", self.sd.active)
        names = [(" ".join(c[:2]), c[-1]) for c in self.sd.calls]
        guard = next(i for i, c in enumerate(self.sd.calls) if c[0] == "systemd-run")
        self.assertLess(guard, names.index(("systemctl stop", SERVICE)), "watchdog must run before Valve's service stops")
        await self.eng.release()
        self.assertEqual(self.sd.active, {SERVICE})
        self.assertEqual(self.target(), 0)

    async def test_no_watchdog_means_no_takeover(self):
        self.sd.fail.add("systemd-run")
        await self.start()
        self.assertFalse(self.fan.active)
        self.assertIn(SERVICE, self.sd.active)
        self.assertIn("watchdog", self.fan.error)

    async def test_taking_over_twice_still_restores_valves_service(self):
        await self.start()
        self.clock.t += 60  # stalled process; the watchdog already handed the fan back
        self.sd.active = {SERVICE}
        await self.eng.tick()
        self.assertEqual(self.sd.active, {f"{GUARD}.service"})
        self.sd.active = set()  # watchdog died, service still stopped by us
        await self.run_for(70, 1)
        self.assertEqual(self.sd.active, {f"{GUARD}.service"})
        await self.eng.release()
        self.assertEqual(self.sd.active, {SERVICE})

    async def test_critical_heat_forces_full_speed_at_once(self):
        await self.start()
        await self.run_for(5, 1)
        self.heat(92)
        await self.run_for(1, 1)
        self.assertEqual(self.target(), MAX_RPM)

    async def test_cpu_sensor_counts_too(self):
        await self.start()
        self.hw.put(f"{ACPI}/temp1_input", 91000)
        await self.run_for(1, 1)
        self.assertEqual(self.target(), MAX_RPM)

    async def test_hot_ssd_overrides_a_quiet_curve(self):
        await self.start()
        self.heat(40)
        self.hw.put(f"{NVME}/temp1_input", 80000)
        await self.run_for(5, 1)
        self.assertGreater(self.target(), 3800)

    async def test_dead_sensors_give_the_fan_back(self):
        await self.start()
        os.remove(self.hw.path(f"{AMD}/temp1_input"))
        os.remove(self.hw.path(f"{ACPI}/temp1_input"))
        await self.run_for(30, 1)
        self.assertEqual(self.sd.active, {SERVICE})
        self.assertIn("SteamOS is controlling the fan", self.fan.error)
        self.assertEqual(self.target(), 0)

    async def test_off_is_never_written_as_zero_while_active(self):
        await self.start()
        self.heat(35)
        self.hw.put(f"{ACPI}/temp1_input", 35000)
        await self.run_for(200, 1)
        self.assertEqual(self.target(), OFF_RPM)
        self.hw.put(f"{BAT}/status", "Charging")
        await self.run_for(1, 1)
        self.assertEqual(self.target(), 1500, "Valve keeps the fan on while charging")

    async def test_no_hunting_around_a_steady_temperature(self):
        await self.start()
        self.heat(70)
        await self.run_for(20, 1)
        seen = set()
        for i in range(60):
            self.heat(70 - i % 3)
            await self.run_for(1, 1)
            seen.add(self.target())
        self.assertEqual(len(seen), 1)

    async def test_recover_after_crash(self):
        await self.start()
        self.build()
        await self.fan.recover()
        self.assertEqual(self.sd.active, {SERVICE})

    async def test_old_bios_is_refused(self):
        self.hw.put("sys/class/dmi/id/bios_version", "F7A0105")
        await self.start()
        self.assertFalse(self.fan.active)
        self.assertEqual(self.sd.active, {SERVICE})

    def test_curve_safety(self):
        flat = clean_points([[t, 0] for t in TEMPS])
        self.assertEqual(flat, [[45, 0], [55, 0], [65, 0], [70, 0], [75, 2000], [80, 3000], [85, 4500], [90, 7300]])
        for bad in ([[45, 0]], [["x", 1]], []):
            self.assertRaises(ValueError, clean_points, bad)
        speeds = [curve_rpm(flat, t / 2) for t in range(40, 220)]
        self.assertEqual(speeds, sorted(speeds))
        self.assertEqual(speeds[-1], MAX_RPM)


class OledFan(Base):
    board = "Galileo"

    async def test_oled_spin_up_speed(self):
        self.cfg.set_default(self.profile(fan="quiet"))
        self.hw.put(f"{AMD}/temp1_input", 55000)
        self.hw.put(f"{ACPI}/temp1_input", 50000)
        await self.eng.refresh()
        self.assertEqual(self.hw.read(f"{EC}/fan1_target"), "2000")


class Playtime(Base):
    """Simulates a battery: 5 W for screen and board, plus 85% of whatever TDP allows."""
    async def simulate(self, hours, demand=15, wh=38.0):
        self.hw.put(f"{BAT}/charge_full", int(40 / 7.7 * 1e6))
        await self.eng.start_playtime(hours)
        ran = 0
        while wh > 40 * 0.03 and ran < 12 * 3600:
            watts = 5 + 0.85 * min(demand, self.hw.get_tdp())
            wh -= watts * 10 / 3600
            self.hw.put(f"{BAT}/charge_now", int(max(wh, 0) / 7.7 * 1e6))
            self.hw.put(f"{BAT}/current_now", int(watts / 7.7 * 1e6))
            await self.run_for(10, 10)
            ran += 10
            if not self.eng.playtime:
                break
        return ran / 3600, wh

    async def test_reaches_the_target_and_uses_the_battery(self):
        ran, left = await self.simulate(4)
        self.assertAlmostEqual(ran, 4, delta=0.05)
        self.assertLess(left, 4, "should not leave performance unused")
        self.assertEqual(self.hw.get_tdp(), 15, "limit is handed back at the end")

    async def test_light_game_is_not_throttled(self):
        await self.simulate(2, demand=5)
        self.assertEqual(self.hw.get_tdp(), 15)

    async def test_impossible_target_says_so(self):
        await self.eng.start_playtime(12)
        self.hw.put(f"{BAT}/current_now", int(7.5 / 7.7 * 1e6))
        await self.run_for(300, 10)
        self.assertEqual(self.eng.playtime["status"], "out_of_reach")
        self.assertEqual(self.hw.get_tdp(), 3)

    async def test_charger_pauses_it(self):
        await self.eng.start_playtime(8)
        await self.run_for(60, 10)
        self.assertLess(self.hw.get_tdp(), 15)
        self.hw.put(AC, 1)
        self.hw.put(f"{BAT}/status", "Charging")
        await self.run_for(10, 10)
        self.assertEqual(self.hw.get_tdp(), 15)


class Insights(Base):
    async def test_measures_draw_per_game(self):
        await self.eng.set_game("570", "Dota 2")
        await self.run_for(600)
        await self.eng.set_game(None, "")
        got = self.cfg.data["insights"]["570"]
        self.assertAlmostEqual(got["watts"], 11.55, delta=0.06)
        self.assertEqual(got["minutes"], 10)

    async def test_short_sessions_are_ignored(self):
        await self.eng.set_game("570", "Dota 2")
        await self.run_for(60)
        await self.eng.set_game(None, "")
        self.assertEqual(self.cfg.data["insights"], {})


class Settings(Base):
    def test_values_are_clamped(self):
        pid = self.profile(tdp=99, gpu_min=5000, gpu_max=10)
        p = self.cfg.data["profiles"][pid]
        self.assertEqual((p["tdp"], p["gpu_min"], p["gpu_max"]), (15, 200, 200))
        self.assertRaises(ValueError, self.profile, governor="a; rm -rf /")
        self.assertRaises(ValueError, self.cfg.save_profile, None, {"name": "  "})

    def test_survives_reload_and_edited_file(self):
        pid = self.profile(tdp=9, fan="even")
        self.cfg.set_game("570", "Dota 2", pid)
        self.build()
        self.assertEqual(self.cfg.data["games"]["570"]["profile"], pid)
        data = json.loads(Path(self.cfg.path).read_text())
        data["profiles"][pid]["tdp"] = 60
        Path(self.cfg.path).write_text(json.dumps(data))
        self.build()
        self.assertEqual(self.cfg.data["profiles"][pid]["tdp"], 15)

    def test_damaged_file_is_kept_aside(self):
        os.makedirs(os.path.dirname(self.cfg.path))
        for text in ("{broken", "[]", '{"profiles": {"a": 1}}'):
            Path(self.cfg.path).write_text(text)
            self.build()
            self.assertIn("damaged", self.cfg.warning)
            self.assertEqual(self.cfg.data["profiles"], DEFAULTS["profiles"])
            self.assertEqual(Path(self.cfg.path + ".damaged").read_text(), text)

    def test_deleting_cleans_references(self):
        pid = self.profile(fan="even")
        self.cfg.set_game("570", "Dota 2", pid)
        self.cfg.set_default(pid)
        self.cfg.set_automation({"ac_profile": pid})
        self.cfg.delete_curve("even")
        self.assertIsNone(self.cfg.data["profiles"][pid]["fan"])
        self.cfg.delete_profile(pid)
        self.assertEqual((self.cfg.data["default_profile"], self.cfg.data["games"],
                          self.cfg.data["automation"]["ac_profile"]), (STEAM, {}, None))
        self.build()
        self.assertNotIn("even", self.cfg.data["curves"], "a deleted built-in must stay deleted")


class Hardware(Base):
    def test_battery_and_telemetry(self):
        b = self.hw.battery()
        self.assertEqual((b["watts"], b["health"], b["wh_full"], b["cycles"]), (11.55, 96, 38.5, 120))
        t = self.hw.telemetry()
        self.assertEqual((t["apu_watts"], t["gpu_percent"], t["gpu_mhz"], t["cpu_mhz"]), (9.0, 71, 800, 2100))

    def test_health_never_passes_100(self):
        self.hw.put(f"{BAT}/charge_full", 5252000)  # 101% of the rated size
        self.assertEqual(self.hw.battery()["health"], 100)

    def test_charge_limit_and_led(self):
        self.hw.set_charge_limit(80)
        self.hw.set_led(30)
        self.assertEqual((self.hw.get_charge_limit(), self.hw.get_led()), (80, 30))
        self.hw.set_charge_limit(5)
        self.assertEqual(self.hw.get_charge_limit(), 50)

    def test_unknown_machine_offers_nothing(self):
        shutil.rmtree(self.hw.root)
        caps = self.hw.capabilities()
        self.assertFalse(any(caps[k] for k in ("tdp", "gpu", "smt", "boost", "fan", "charge_limit", "led", "epps")))
        self.hw.telemetry()

    def test_writes_never_create_files(self):
        with self.assertRaises(OSError):
            super(FakeDeck, self.hw).write("sys/class/nope", 1)
        self.assertFalse(self.hw.exists("sys/class/nope"))


class Storage(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.home, True)
        self.lib = Path(self.home) / ".local/share/Steam/steamapps"
        for rel in ("shadercache/570/a", "compatdata/570/pfx/save", "shadercache/999/a", "shadercache/777/a",
                    "shadercache/3000000000/a", "compatdata/999/pfx/save"):
            (self.lib / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.lib / rel).write_bytes(b"x" * 5000)
        (self.lib / "appmanifest_570.acf").write_text("")
        # 777 is on an SD card that is not inserted right now
        (self.lib / "libraryfolders.vdf").write_text(
            '"libraryfolders"\n{\n "0"\n {\n  "path"  "/gone/sd"\n  "apps"\n  {\n   "777"   "123"\n  }\n }\n}')
        self.games = Games(self.home)

    def test_leftovers_only_uninstalled(self):
        self.assertEqual(self.games.overview()["leftover_count"], 1)
        self.games.clean_leftovers()
        self.assertEqual(sorted(p.name for p in (self.lib / "shadercache").iterdir()), ["3000000000", "570", "777"])
        self.assertTrue((self.lib / "compatdata/999/pfx/save").exists(), "prefixes may hold saves")

    def test_unreadable_library_deletes_nothing(self):
        (self.lib / "appmanifest_570.acf").unlink()
        (self.lib / "libraryfolders.vdf").unlink()
        self.games.clean_leftovers()
        self.assertEqual(len(list((self.lib / "shadercache").iterdir())), 4)

    def test_prefix_backup_cycle(self):
        save = self.lib / "compatdata/570/pfx/save"
        self.games.reset_prefix("570")
        self.assertFalse(save.exists())
        save.parent.mkdir(parents=True)
        save.write_text("new")
        with self.assertRaises(ValueError):
            self.games.reset_prefix("570")
        self.games.restore_prefix("570")
        self.assertEqual(save.stat().st_size, 5000)
        self.assertEqual((self.lib / f"compatdata/570{BACKUP}/pfx/save").read_text(), "new")
        self.games.delete_backup("570")
        self.assertFalse(self.games.storage("570")["has_backup"])
        self.assertTrue(save.exists())

    def test_installed_lists_games_without_runtimes(self):
        for appid, name in (("570", "Dota 2"), ("10", "Proton 9.0"), ("11", "Steam Linux Runtime 3.0 (sniper)"), ("12", "a Game")):
            (self.lib / f"appmanifest_{appid}.acf").write_text(f'"AppState"\n{{\n "appid" "{appid}"\n "name"  "{name}"\n}}')
        self.assertEqual([g["name"] for g in self.games.installed()], ["a Game", "Dota 2"])

    def test_bad_ids_cannot_escape(self):
        for bad in ("..", "../..", "", "0", "570/..", "5 7", None, "-1", "٣"):
            self.assertRaises(ValueError, clean_appid, bad)
            self.assertRaises(ValueError, self.games.clear_shaders, bad)


if __name__ == "__main__":
    unittest.main()
