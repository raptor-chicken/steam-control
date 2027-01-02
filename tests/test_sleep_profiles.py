"""The sleep drain report, the built-in profiles and keeping Wi-Fi awake."""
import copy
import json
import os


from fake_deck import BAT
from test_backend import AC, Base
from deck_command.config import ABOUT, OLD_BUILTINS, SLEEPS, Config, builtin_profiles


class FakeWifi:
    def __init__(self, saving=True):
        self.saving, self.present, self.sets = saving, True, []

    async def get(self):
        return self.saving if self.present else None

    async def set(self, on):
        if self.present:
            self.saving = on
            self.sets.append(on)
        return self.present


class Sleeping(Base):
    def setUp(self):
        super().setUp()
        self.bad = []

        async def bad(*a):
            self.bad.append(a)
        self.eng.on_bad_sleep = bad

    async def sleep(self, hours, percent):
        """Full is 5,000,000, so one percent is 50,000."""
        await self.run_for(10)
        self.clock.suspended += hours * 3600
        self.hw.put(f"{BAT}/charge_now", int(self.hw.read(f"{BAT}/charge_now")) - int(percent * 50000))
        await self.eng.tick()
        await self.run_for(15)

    def sleeps(self):
        return [(s["minutes"], s["used"], s["game"]) for s in self.cfg.data["sleeps"]]

    async def test_records_time_and_drain(self):
        await self.sleep(8, 6)
        self.assertEqual(self.sleeps(), [(480, 6.0, "")])
        self.assertEqual(self.bad, [])
        self.assertEqual(Config(self.cfg.path).data["sleeps"], self.cfg.data["sleeps"])

    async def test_warns_only_about_high_drain(self):
        await self.sleep(5, 30)
        self.assertEqual(self.bad, [(30.0, 300)])
        self.cfg.set_automation({"sleep_warn": False})
        await self.sleep(5, 30)
        self.assertEqual((len(self.bad), len(self.sleeps())), (1, 2))

    async def test_remembers_the_open_game(self):
        await self.eng.set_game("10", "Hades")
        await self.sleep(2, 1)
        self.assertEqual(self.sleeps(), [(120, 1.0, "Hades")])

    async def test_short_sleeps_are_ignored(self):
        await self.sleep(0.2, 1)
        self.assertEqual(self.sleeps(), [])

    async def test_charging_makes_the_drain_unknown(self):
        self.hw.put(AC, 1)
        await self.sleep(8, 0)  # plugged in all night
        self.hw.put(AC, 0)
        await self.sleep(8, -20)  # charged in between, unplugged again
        self.assertEqual(self.sleeps(), [])
        await self.run_for(10)
        self.clock.suspended += 8 * 3600
        self.hw.put(AC, 1)  # plugged in on waking
        await self.eng.tick()
        await self.run_for(15)
        self.assertEqual(self.sleeps(), [])

    async def test_a_brief_wake_does_not_split_the_night(self):
        await self.run_for(10)
        for hours in (3, 4):
            self.clock.suspended += hours * 3600
            self.hw.put(f"{BAT}/charge_now", int(self.hw.read(f"{BAT}/charge_now")) - 100000)
            await self.eng.tick()
            self.clock.t += 2
            await self.eng.tick()
        await self.run_for(15)
        self.assertEqual(self.sleeps(), [(420, 4.0, "")])

    async def test_a_tiny_gain_counts_as_no_drain(self):
        await self.sleep(1, -0.2)
        self.assertEqual(self.sleeps(), [(60, 0.0, "")])

    async def test_keeps_only_the_latest(self):
        for _ in range(SLEEPS + 3):
            self.hw.put(f"{BAT}/charge_now", 4000000)
            await self.sleep(1, 1)
        self.assertEqual(len(self.sleeps()), SLEEPS)

    async def test_missing_battery_and_full_disk_are_harmless(self):
        self.cfg.save = lambda: (_ for _ in ()).throw(OSError(28, "No space left on device"))
        await self.sleep(8, 6)
        self.assertEqual(len(self.sleeps()), 1)
        self.hw.put(f"{BAT}/type", "Nothing")
        self.clock.suspended += 8 * 3600
        await self.run_for(20)
        self.assertEqual(len(self.sleeps()), 1)


class Builtins(Base):
    def test_all_have_an_explanation_and_valid_values(self):
        for oled in (False, True):
            profiles = builtin_profiles(oled)
            self.assertEqual(set(profiles), set(ABOUT))
            for pid, p in profiles.items():
                if p["tdp"]:
                    self.assertTrue(3 <= p["tdp"] <= 15, pid)

    def test_oled_gets_its_own_limits(self):
        oled = Config(os.path.join(self.tmp, "oled.json"), oled=True).data["profiles"]
        self.assertEqual([oled[p]["tdp"] for p in ("eco", "balanced", "performance")], [6, 11, 15])

    def old_settings(self, **changes):
        self.cfg.save()
        with open(self.cfg.path, encoding="utf-8") as f:
            d = json.load(f)
        d["version"], d["profiles"] = 2, {"steam": d["profiles"]["steam"], **copy.deepcopy(OLD_BUILTINS)}
        for p in d["profiles"].values():
            p.pop("wifi_awake")
        d.pop("sleeps"), d.pop("profile_use"), d["automation"].pop("sleep_warn")
        for pid, values in changes.items():
            d["profiles"][pid].update(values)
        with open(self.cfg.path, "w", encoding="utf-8") as f:
            json.dump(d, f)
        return Config(self.cfg.path)

    def test_an_update_improves_only_untouched_profiles(self):
        mine = self.old_settings(eco={"tdp": 4}, balanced={"name": "My balanced"})
        now, new = mine.data["profiles"], builtin_profiles()
        self.assertEqual(mine.warning, "")
        self.assertEqual(now["streaming"], new["streaming"])
        self.assertEqual(now["eco"], {**OLD_BUILTINS["eco"], "tdp": 4})
        self.assertEqual(now["balanced"]["name"], "My balanced")
        mine.save()
        self.assertEqual(Config(mine.path).data["profiles"], now)

    def test_reset_and_restore(self):
        c = self.cfg
        c.save_profile("eco", {**c.data["profiles"]["eco"], "tdp": 3})
        c.delete_profile("streaming")
        own = c.save_profile(None, {"name": "Streaming", "tdp": 9})
        self.assertNotEqual(own, "streaming")
        self.assertEqual((c.builtin_view()["changed"], c.builtin_view()["missing"]), (["eco"], ["streaming"]))
        c.reset_profile("eco")
        c.reset_profile(None)
        self.assertEqual((c.builtin_view()["changed"], c.builtin_view()["missing"]), ([], []))
        self.assertEqual(c.data["profiles"][own]["tdp"], 9)
        self.assertRaises(ValueError, c.reset_profile, own)
        self.assertRaises(ValueError, c.reset_profile, "nope")

    async def test_measures_each_profile(self):
        self.cfg.set_default("eco")
        await self.eng.set_game("10", "G")
        await self.run_for(600)
        self.cfg.set_default("performance")
        self.hw.put(f"{BAT}/current_now", 3000000)
        await self.run_for(600)
        await self.eng.set_game(None, "")
        use = self.cfg.data["profile_use"]
        self.assertAlmostEqual(use["eco"]["watts"], 11.6, delta=0.3)
        self.assertAlmostEqual(use["performance"]["watts"], 23.1, delta=0.3)
        self.cfg.save_profile("eco", {**self.cfg.data["profiles"]["eco"], "name": "Saver"})
        self.assertIn("eco", use)  # a new name changes nothing
        self.cfg.save_profile("eco", {**self.cfg.data["profiles"]["eco"], "tdp": 8})
        self.assertNotIn("eco", use)

    async def test_editing_during_a_game_drops_old_readings(self):
        self.cfg.set_default("eco")
        await self.eng.set_game("10", "G")
        await self.run_for(600)
        self.cfg.save_profile("eco", {**self.cfg.data["profiles"]["eco"], "tdp": 8})
        await self.eng.set_game(None, "")
        self.assertEqual(self.cfg.data["profile_use"], {})


class WifiAwake(Base):
    def setUp(self):
        super().setUp()
        self.wifi = self.eng.wifi = FakeWifi()

    async def test_only_streaming_keeps_it_awake(self):
        await self.run_for(20)
        self.assertEqual(self.wifi.sets, [])
        self.cfg.set_default("streaming")
        await self.run_for(20)
        self.assertEqual(self.wifi.sets, [False])
        self.cfg.set_default("balanced")
        await self.run_for(20)
        self.assertEqual(self.wifi.sets, [False, True])
        self.assertNotIn("wifi", self.eng.originals)

    async def test_returns_to_the_users_own_choice(self):
        self.cfg.set_default("streaming")
        await self.run_for(10)
        self.cfg.data["wifi_powersave"] = False
        await self.eng.release()
        self.assertFalse(self.wifi.saving)

    async def test_written_again_after_sleep(self):
        self.cfg.set_default("streaming")
        await self.run_for(10)
        self.wifi.saving = True  # the driver resets while asleep
        self.clock.suspended += 60
        await self.run_for(10)
        self.assertFalse(self.wifi.saving)

    async def test_waits_for_wifi_without_hammering(self):
        self.wifi.present = False
        asked = []
        get = self.wifi.get
        self.wifi.get = lambda: asked.append(1) or get()
        self.cfg.set_default("streaming")
        await self.run_for(300)
        self.assertLess(len(asked), 8)
        self.assertEqual(self.eng.errors, [])
        self.wifi.present = True
        await self.run_for(70)
        self.assertFalse(self.wifi.saving)

    async def test_a_crash_is_cleaned_up_on_the_next_start(self):
        self.cfg.set_default("streaming")
        await self.run_for(10)
        self.cfg.set_default("steam")
        self.build()
        self.eng.wifi = self.wifi
        await self.run_for(10)
        self.assertTrue(self.wifi.saving)
