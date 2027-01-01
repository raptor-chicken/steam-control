import json
import os
import random

from fake_deck import AMD, BAT, FakeDeck
from test_backend import AC, Base
from deck_command.auto import AUTO_MIN, AutoPower
from deck_command.config import DEFAULTS, STEAM, Config
from deck_command.repair import Repair


class Game:
    """A pretend game. More watts buy more speed, with less and less effect."""
    def __init__(self, need, cpu=0.3, limited=True, seed=1):
        self.need, self.cpu, self.limited, self.rng = need, cpu, limited, random.Random(seed)
        self.late = 0.0

    @staticmethod
    def speed(watts):
        return (watts / 15) ** 0.55

    def second(self, watts):
        """Play one second. Returns the load the Deck would report."""
        need = self.need * self.rng.uniform(0.94, 1.06)
        busy = 1 if not self.limited else need / self.speed(watts)
        thread = self.cpu * self.rng.uniform(0.9, 1.1) / self.speed(watts)
        self.late += max(0, max(busy, thread) - 1) if self.limited else 0
        return 100 * min(1, max(busy, thread))


class AutoPowerRules(Base):
    def play(self, auto, game, seconds, ceiling=15, start=0):
        levels = []
        for now in range(start, start + seconds):
            levels.append(auto.step(game.second(levels[-1] if levels else auto.level or ceiling), ceiling, now))
        return levels

    def test_light_game_settles_low_without_stutter(self):
        game = Game(0.35)
        levels = self.play(AutoPower(), game, 600)
        self.assertLessEqual(sum(levels[120:]) / 480, 7)
        self.assertLess(game.late / 600, 0.01)

    def test_cpu_heavy_game_is_not_starved(self):
        game = Game(0.2, cpu=0.72)
        levels = self.play(AutoPower(), game, 600)
        self.assertLess(game.late / 600, 0.01)
        self.assertLess(sum(levels) / 600, 14.5)

    def test_game_without_a_frame_limit_gets_everything(self):
        self.assertEqual(set(self.play(AutoPower(), Game(1, limited=False), 300)), {15})

    def test_sudden_action_gets_power_within_seconds(self):
        auto, game = AutoPower(), Game(0.3)
        self.play(auto, game, 200)
        self.assertLess(auto.level, 8)
        game.need = 0.9
        levels = self.play(auto, game, 12, start=200)
        self.assertGreaterEqual(levels[9], 13)

    def test_it_does_not_keep_hunting(self):
        for need in (0.3, 0.45, 0.6, 0.75):
            auto, game = AutoPower(), Game(need)
            self.play(auto, game, 300)
            levels = self.play(auto, game, 600, start=300)
            changes = sum(a != b for a, b in zip(levels, levels[1:]))
            self.assertLess(changes, 30, need)

    def test_always_within_limits_even_with_nonsense_readings(self):
        rng, auto = random.Random(3), AutoPower()
        now = 0
        for _ in range(5000):
            now += rng.choice([0, 1, 1, 5, 4000])
            ceiling = rng.choice([3, 5, 10, 15])
            level = auto.step(rng.choice([None, 0, 50, 89, 100, rng.uniform(0, 100)]), ceiling, now)
            self.assertTrue(min(AUTO_MIN, ceiling) <= level <= ceiling)

    def test_lost_reading_means_full_power(self):
        auto = AutoPower()
        self.play(auto, Game(0.2), 100)
        self.assertEqual(auto.step(None, 15, 101), 15)


class AutoPowerOnDeck(Base):
    async def start(self, **values):
        self.cfg.set_default(self.profile(auto=True, **values))
        await self.eng.refresh()
        await self.eng.set_game("10", "G")

    async def test_lowers_in_a_game_and_returns_after_it(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 30)
        await self.start(tdp=12)
        self.assertEqual(self.hw.get_tdp(), 12)
        await self.run_for(60, 1)
        self.assertEqual(self.hw.get_tdp(), AUTO_MIN)
        await self.eng.set_game(None, "")
        self.assertEqual(self.hw.get_tdp(), 12)
        self.cfg.set_default(STEAM)
        await self.eng.refresh()
        self.assertEqual(self.hw.get_tdp_raw(), [15000000] * 2)

    async def test_touches_only_the_limit(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 30)
        await self.start(gpu_min=200, gpu_max=1000, boost=False, smt=False)
        self.hw.log.clear()
        await self.run_for(60, 1)
        self.assertEqual({name for name, _ in self.hw.log}, {"power1_cap", "power2_cap"})

    async def test_menus_do_not_lower_it(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 5)
        self.cfg.set_default(self.profile(auto=True))
        await self.run_for(60, 1)
        self.assertEqual(self.hw.get_tdp(), 15)

    async def test_sleep_and_broken_sensor_go_back_to_full(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 30)
        await self.start()
        await self.run_for(60, 1)
        self.clock.suspended += 600
        self.clock.t += 1
        await self.eng.tick()
        self.assertGreaterEqual(self.hw.get_tdp(), 13)
        await self.run_for(60, 1)
        self.hw.put(f"{AMD}/device/gpu_busy_percent", "?")
        await self.run_for(2, 1)
        self.assertEqual(self.hw.get_tdp(), 15)

    async def test_error_in_the_controller_goes_back_to_full(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 30)
        await self.start()
        await self.run_for(60, 1)
        self.hw.load = lambda: 1 / 0
        await self.run_for(2, 1)
        self.assertEqual(self.hw.get_tdp(), 15)

    async def test_playtime_target_stays_the_upper_limit(self):
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 99)
        self.hw.put(f"{BAT}/current_now", 3000000)
        await self.start()
        await self.eng.start_playtime(12)
        await self.run_for(300, 1)
        self.assertLessEqual(self.hw.get_tdp(), self.eng.playtime["tdp"])

    def test_busiest_thread_counts(self):
        stat = lambda busy: "cpu 0 0 0 0 0\n" + "\n".join(f"cpu{i} {busy if i == 3 else 0} 0 0 {100 if i != 3 else 100 - busy} 0" for i in range(8))
        self.hw.put(f"{AMD}/device/gpu_busy_percent", 20)
        self.hw.put("proc/stat", "\n".join(f"cpu{i} 0 0 0 0 0" for i in range(8)))
        self.assertEqual(self.hw.load(), 20)
        self.hw.put("proc/stat", stat(90))
        self.assertEqual(round(self.hw.load()), 90)


class Dock(Base):
    def plug(self, status):
        self.hw.put("sys/class/drm/card0-eDP-1/status", "connected")
        self.hw.put("sys/class/drm/card0-DP-1/status", status)

    async def test_switches_with_the_monitor(self):
        self.plug("disconnected")
        self.assertTrue(self.hw.capabilities()["dock"])
        self.cfg.set_automation({"dock_profile": "performance", "ac_profile": "balanced", "low_profile": "eco"})
        await self.run_for(10)
        self.assertEqual(self.eng.active, STEAM)
        self.plug("connected")
        self.hw.put(AC, 1)
        await self.run_for(10)
        self.assertEqual((self.eng.active, self.eng.reason), ("performance", "docked"))
        self.assertEqual(self.toasts, [("Performance", "docked")])
        self.cfg.set_game("10", "G", "streaming")
        await self.eng.set_game("10", "G")
        self.assertEqual(self.eng.active, "streaming")
        await self.eng.set_game(None, "")
        self.plug("disconnected")
        await self.run_for(10)
        self.assertEqual(self.eng.reason, "charger")
        self.hw.put(AC, 0)
        await self.run_for(10)
        self.assertEqual(self.eng.active, STEAM)

    async def test_no_connector_means_no_dock(self):
        self.assertFalse(self.hw.docked())
        self.assertFalse(self.hw.capabilities()["dock"])


class NewSettings(Base):
    def save_raw(self, data):
        os.makedirs(os.path.dirname(self.cfg.path), exist_ok=True)
        with open(self.cfg.path, "w") as f:
            json.dump(data, f)
        return Config(self.cfg.path)

    def test_settings_from_1_2_gain_auto_power_once(self):
        old = json.loads(json.dumps(DEFAULTS))
        old["version"] = 1
        del old["levels"], old["profiles"]["auto"], old["automation"]["dock_profile"]
        for p in old["profiles"].values():
            del p["auto"]
        old["profiles"]["mine"] = {**old["profiles"]["eco"], "name": "Mine"}
        cfg = self.save_raw(old)
        self.assertEqual(cfg.warning, "")
        self.assertTrue(cfg.data["profiles"]["auto"]["auto"])
        self.assertFalse(cfg.data["profiles"]["mine"]["auto"])
        cfg.delete_profile("auto")
        self.assertNotIn("auto", Config(self.cfg.path).data["profiles"])

    def test_deleting_the_dock_profile_clears_it(self):
        self.cfg.set_automation({"dock_profile": "eco"})
        self.cfg.delete_profile("eco")
        self.assertIsNone(self.cfg.data["automation"]["dock_profile"])

    def test_levels_are_checked_and_survive_a_reload(self):
        self.cfg.set_levels("5", "G", {"brightness": 0.5, "volumes": {f"out{i}": 0.1 for i in range(20)}})
        self.assertEqual(len(self.cfg.data["levels"]["5"]["volumes"]), 8)
        self.assertEqual(Config(self.cfg.path).data["levels"], self.cfg.data["levels"])
        for bad in ({"brightness": 2}, {"brightness": "x"}, {"volumes": {"a": -1}}, {"volumes": {"a": float("nan")}}):
            with self.assertRaises(ValueError):
                self.cfg.set_levels("5", "G", bad)
        self.cfg.set_levels("5", "G", None)
        self.assertEqual(self.cfg.data["levels"], {})


class Repairs(Base):
    def setUp(self):
        super().setUp()
        self.calls, self.answers = [], {}

        async def run(*args, **_):
            line = " ".join(args)
            self.calls.append(line)
            return next((a for key, a in self.answers.items() if key in line), (0, ""))

        async def sleep(_):
            pass
        self.fix = Repair(run, "deck", 1000, sleep).fix

    async def test_sound_restarts_as_the_user(self):
        self.assertIn("Sound restarted", await self.fix("sound"))
        restart = next(c for c in self.calls if " restart " in c)
        self.assertTrue(restart.startswith("runuser -u deck -- env XDG_RUNTIME_DIR=/run/user/1000 "))
        self.assertTrue(all(unit in restart for unit in ("pipewire.service", "pipewire-pulse.service", "wireplumber.service")))

    async def test_sound_that_stays_down_is_reported(self):
        self.answers = {"is-active --quiet wireplumber": (3, "")}
        with self.assertRaisesRegex(ValueError, "did not come back"):
            await self.fix("sound")

    async def test_wifi_switches_both_halves_in_one_unit(self):
        self.answers = {"-t radio wifi": (0, "enabled\n"), "STATE": (0, "connected\n")}
        self.assertEqual(await self.fix("wifi"), "Wi-Fi restarted and connected")
        unit = next(c for c in self.calls if c.startswith("systemd-run"))
        self.assertTrue(unit.endswith("nmcli radio wifi off; sleep 1; nmcli radio wifi on"))

    async def test_wifi_you_turned_off_stays_off(self):
        self.answers = {"-t radio wifi": (0, "disabled\n")}
        with self.assertRaisesRegex(ValueError, "turned off"):
            await self.fix("wifi")
        self.assertEqual(len(self.calls), 1)

    async def test_wifi_comes_back_on_when_the_unit_fails(self):
        self.answers = {"-t radio wifi": (0, "enabled\n"), "systemd-run": (124, "timed out")}
        with self.assertRaises(ValueError):
            await self.fix("wifi")
        self.assertEqual(self.calls[-1], "nmcli radio wifi on")

    async def test_bluetooth_and_unknown(self):
        self.assertIn("Bluetooth restarted", await self.fix("bluetooth"))
        self.answers = {"is-active": (3, "")}
        with self.assertRaises(ValueError):
            await self.fix("bluetooth")
        with self.assertRaises(ValueError):
            await self.fix("everything")


class Recovery(Base):
    """What happens when the hardware says no."""
    def break_writes(self, *names):
        write = self.hw.write

        def broken(rel, value):
            if rel and rel.split("/")[-1] in names:
                raise OSError(16, "Device or resource busy")
            return write(rel, value)
        self.hw.write = broken
        return lambda: setattr(self.hw, "write", write)

    async def test_a_failed_setting_is_tried_again(self):
        self.cfg.set_default("eco")
        repair = self.break_writes("energy_performance_preference")
        await self.run_for(20)
        self.assertEqual(len(self.eng.errors), 1)
        repair()
        self.hw.log.clear()
        await self.run_for(60)
        self.assertEqual((self.eng.errors, self.hw.get_epp()), ([], "power"))
        self.assertEqual({name for name, _ in self.hw.log}, {"energy_performance_preference"})

    async def test_half_a_reading_is_never_the_original(self):
        good = self.hw.read(f"{AMD}/power1_cap")
        self.hw.put(f"{AMD}/power1_cap", "")
        self.cfg.set_default("eco")
        await self.eng.refresh()
        self.assertNotIn("tdp", self.eng.originals)
        self.hw.put(f"{AMD}/power1_cap", good)
        await self.run_for(30)
        self.assertEqual(self.hw.get_tdp(), 5)
        await self.eng.release()
        self.assertEqual(self.hw.get_tdp_raw(), [15000000] * 2)

    async def test_turning_off_keeps_trying_to_restore(self):
        self.cfg.set_default("eco")
        await self.eng.refresh()
        write, failures = self.hw.write, [1, 1]

        def busy_twice(rel, value):
            if rel.endswith("power1_cap") and failures:
                failures.pop()
                raise OSError(16, "busy")
            return write(rel, value)
        self.hw.write = busy_twice
        await self.eng.release()
        self.assertEqual(self.hw.get_tdp(), 15)

    async def test_full_disk_does_not_block_restoring(self):
        self.cfg.set_default("eco")
        await self.eng.set_game("10", "G")
        await self.run_for(300)
        self.cfg.save = lambda: (_ for _ in ()).throw(OSError(28, "No space left on device"))
        await self.eng.set_game(None, "")
        await self.eng.release()
        self.assertEqual(self.hw.get_tdp(), 15)
