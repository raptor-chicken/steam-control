"""Each built-in profile must really change the hardware, and say so when it can't."""
import itertools

from fake_deck import AMD, CPU
from test_backend import Base
from test_sleep_profiles import FakeWifi
from deck_command.config import STEAM, builtin_profiles


class Effects(Base):
    def build(self):
        super().build()
        self.wifi = self.eng.wifi = FakeWifi()
        self.cfg.data["profiles"] = builtin_profiles(self.board == "Galileo")

    async def use(self, pid):
        self.cfg.set_default(pid)
        await self.eng.refresh(force=True)
        return self.hw.stats(), self.wifi.saving

    async def test_every_profile_changes_the_hardware(self):
        stock = self.hw.stats(), self.wifi.saving
        seen = {STEAM: stock}
        for pid in self.cfg.data["profiles"]:
            if pid == STEAM:
                continue
            seen[pid] = await self.use(pid)
            checks = await self.eng.checks()
            self.assertEqual({k: v for k, v in checks.items() if v != "ok" and (self.epp or k != "epp")}, {}, pid)
            self.assertIn("tdp", checks)
        # Auto power starts at full power and only acts while a game runs: test_features covers that.
        same = [(a, b) for a, b in itertools.combinations(seen, 2) if seen[a] == seen[b]]
        self.assertEqual(same, [(STEAM, "auto")])

    async def test_nothing_is_left_over_from_the_profile_before(self):
        ids = list(self.cfg.data["profiles"])
        alone = {}
        for pid in ids:
            await self.use(STEAM)
            alone[pid] = await self.use(pid)
        for a, b in itertools.permutations(ids, 2):
            await self.use(a)
            self.assertEqual(await self.use(b), alone[b], f"{a} -> {b}")

    async def test_wins_over_lower_limits_set_in_steam(self):
        self.hw.set_tdp(6)
        await self.use("performance")
        self.assertEqual(self.hw.get_tdp(), 15)
        for change in (lambda: self.hw.set_tdp(4), lambda: self.hw.set_cpu_max(1000)):
            self.cfg.save_profile("performance", {**self.cfg.data["profiles"]["performance"], "cpu_max": 3000})
            await self.run_for(5)
            change()
            await self.run_for(10)
            self.assertEqual((self.hw.get_tdp(), self.hw.get_cpu_max()), (15, 3000))

    async def test_processor_settings_are_held_too(self):
        if not self.epp:
            return
        await self.use("eco")
        self.hw.set_epp("performance")
        self.assertEqual((await self.eng.checks())["epp"], "changed")
        await self.run_for(10)
        self.assertEqual((await self.eng.checks())["epp"], "ok")

    async def test_an_ignored_setting_is_reported_and_retried_calmly(self):
        write, writes = self.hw.write, []

        def deaf(rel, value):
            if rel.endswith("cpufreq/boost"):
                return writes.append(value)
            return write(rel, value)
        self.hw.write = deaf
        await self.use("eco")
        self.assertEqual(self.eng.errors, ["boost: the Deck kept its own value"])
        self.assertEqual((await self.eng.checks())["boost"], "failed")
        self.assertEqual(self.hw.get_tdp(), self.cfg.data["profiles"]["eco"]["tdp"])
        await self.run_for(600)
        self.assertLess(len(writes), 12)
        self.hw.write = write
        await self.run_for(300)
        self.assertEqual(self.eng.errors, [])

    async def test_a_missing_control_is_named(self):
        self.hw.path(f"{CPU}/cpufreq/boost").unlink()
        self.wifi.present = False
        await self.use("streaming")
        checks = await self.eng.checks()
        self.assertEqual((checks["boost"], checks["wifi"], checks["tdp"]), ("missing", "missing", "ok"))

    async def test_boost_switch_per_core(self):
        self.hw.path(f"{CPU}/cpufreq/boost").unlink()
        for i in range(8):
            self.hw.put(f"{CPU}/cpufreq/policy{i}/boost", 1)
        await self.use("eco")
        self.assertEqual({self.hw.read(f"{CPU}/cpufreq/policy{i}/boost") for i in range(8)}, {"0"})
        await self.use(STEAM)
        self.assertTrue(self.hw.get_boost())

    async def test_a_rounded_speed_cap_counts(self):
        pid = self.profile(cpu_max=2450)
        await self.use(pid)
        for i in range(8):
            self.hw.put(f"{CPU}/cpufreq/policy{i}/scaling_max_freq", 2400000)
        self.assertEqual((await self.eng.checks())["cpu_max"], "ok")

    async def test_steam_default_claims_nothing(self):
        await self.use(STEAM)
        self.assertEqual(await self.eng.checks(), {})
        self.assertEqual(self.hw.read_int(f"{AMD}/power1_cap"), 15000000)


class EffectsOled(Effects):
    board = "Galileo"


class EffectsWithoutEpp(Effects):
    epp = False

    async def test_speed_profiles_fall_back_to_the_governor(self):
        for pid, governor in (("performance", "performance"), ("emulation", "performance"), ("eco", "powersave")):
            await self.use(pid)
            self.assertEqual(self.hw.get_governor(), governor, pid)
        self.assertEqual((await self.eng.checks())["epp"], "missing")
        await self.use("performance")
        self.assertEqual((await self.eng.checks())["epp"], "ok")
