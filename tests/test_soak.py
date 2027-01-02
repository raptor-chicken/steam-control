"""Long random sessions with failing hardware. Whatever happens, the Deck must stay within its
limits, recover once the hardware does, and end up exactly as it was."""
import random

from fake_deck import ACPI, AMD, BAT, EC
from test_backend import AC, Base
from test_sleep_profiles import FakeWifi
from deck_command.config import STEAM
from deck_command.fan import MAX_RPM, SERVICE


class Soak(Base):
    faults = 0.0

    def setUp(self):
        super().setUp()
        write, read = self.hw.write, self.hw.read

        def flaky_write(rel, value):
            if self.rng.random() < self.faults:
                raise OSError(16, "Device or resource busy")
            return write(rel, value)

        def flaky_read(rel):
            return None if self.rng.random() < self.faults / 10 else read(rel)
        self.hw.write, self.hw.read = flaky_write, flaky_read
        self.hw.put("sys/class/drm/card0-DP-1/status", "disconnected")
        self.wifi = self.eng.wifi = FakeWifi()

    def random_profile(self):
        r = self.rng
        maybe = lambda value: value if r.random() < 0.5 else None
        return {"name": "R", "tdp": maybe(r.randint(-5, 40)), "gpu_min": maybe(r.randint(0, 3000)), "gpu_max": maybe(r.randint(0, 3000)),
                "boost": maybe(r.random() < 0.5), "smt": maybe(r.random() < 0.5), "cpu_max": maybe(r.randint(0, 9000)),
                "governor": maybe(r.choice(["performance", "powersave"])), "epp": maybe(r.choice(["power", "performance"])),
                "fan": maybe(r.choice(list(self.cfg.data["curves"]))), "auto": r.random() < 0.4, "wifi_awake": r.random() < 0.3}

    async def act(self):
        r, e, c, hw = self.rng, self.eng, self.cfg, self.hw
        profiles = list(c.data["profiles"])
        kind = r.randrange(17)
        if kind == 0:
            c.set_default(r.choice(profiles))
        elif kind == 1 and len(profiles) < 15:
            c.save_profile(None, self.random_profile())
        elif kind == 2 and len(profiles) > 3:
            c.delete_profile(r.choice([p for p in profiles if p != STEAM]))
        elif kind == 3:
            await e.set_game(r.choice([None, "10", "20", "30"]), "G")
        elif kind == 4:
            c.set_game(r.choice(["10", "20"]), "G", r.choice([None, *profiles]))
        elif kind == 5:
            hw.put(AC, r.randint(0, 1))
            hw.put(f"{BAT}/status", r.choice(["Charging", "Discharging", "Full"]))
        elif kind == 6:
            hw.put(f"{BAT}/capacity", r.randint(1, 100))
        elif kind == 7:
            hw.put("sys/class/drm/card0-DP-1/status", r.choice(["connected", "disconnected"]))
        elif kind == 8:
            self.clock.suspended += r.choice([5, 600, 90000])
            hw.put(f"{BAT}/charge_now", r.randint(0, 5000000))
        elif kind == 9:
            await (e.start_playtime(r.uniform(0, 20)) if r.random() < 0.6 else e.stop_playtime())
        elif kind == 10:
            c.data["enabled"] = r.random() < 0.8
        elif kind == 11:
            hw.put(f"{AMD}/temp1_input", r.randint(35, 99) * 1000)
            hw.put(f"{ACPI}/temp1_input", r.randint(35, 99) * 1000)
        elif kind == 12:
            hw.put(f"{AMD}/device/gpu_busy_percent", r.randint(0, 100))
        elif kind == 13:
            key = r.choice(["ac_profile", "dock_profile", "low_profile"])
            c.set_automation({key: r.choice([None, *profiles]), "hold": r.random() < 0.8})
        elif kind == 14:
            self.wifi.present = r.random() < 0.7
        elif kind == 15:
            c.reset_profile(r.choice([None, *c.builtins]))
        elif "tdp" in e.originals:  # Steam's own slider, while we hold the limit
            hw.put(f"{AMD}/power1_cap", r.randint(3, 15) * 10**6)
        await e.refresh(force=r.random() < 0.5)

    def check(self):
        for cap in (1, 2):
            self.assertTrue(3 * 10**6 <= int(self.hw.path(f"{AMD}/power{cap}_cap").read_text()) <= 15 * 10**6)
        fan = int(self.hw.path(f"{EC}/fan1_target").read_text())
        self.assertTrue(fan in (0, 10) or 1500 <= fan <= MAX_RPM, fan)
        low, high = self.hw.sclk
        self.assertTrue(200 <= low <= high <= 1600)
        if not self.fan.active:
            self.assertIn(SERVICE, self.sd.active, "SteamOS must control the fan when we don't")
        elif self.faults == 0 and self.fan.target and max(t or 0 for t in self.hw.temps().values()) >= 90:
            self.assertEqual(fan, MAX_RPM)

    async def session(self, seed, steps=250):
        self.rng = random.Random(seed)
        before = self.hw.stats()
        for _ in range(steps):
            self.faults = self.rng.choice([0, 0, 0.05, 0.5])
            try:
                await self.act()
            except ValueError:
                pass  # a refused request, shown to the user as a message
            for _ in range(self.rng.randint(0, 6)):
                self.clock.t += self.rng.choice([1, 1, 5])
                await self.eng.tick()
            self.faults = 0
            self.clock.t += 1
            await self.eng.tick()
            self.check()
        # The hardware works again: everything must settle without any user action.
        self.wifi.present = True
        await self.run_for(400)
        self.assertEqual(self.eng.errors, [])
        self.check()
        await self.eng.release()
        self.assertEqual(self.hw.stats(), before, f"seed {seed}")
        self.assertEqual(self.eng.originals, {})
        self.assertTrue(self.wifi.saving)
        self.assertTrue(all(s["minutes"] >= 20 and 0 <= s["used"] <= 100 for s in self.cfg.data["sleeps"]))
        self.assertIn(SERVICE, self.sd.active)


for _seed in range(12):
    def _make(seed):
        async def test(self):
            await self.session(seed)
        return test
    setattr(Soak, f"test_random_session_{_seed}", _make(_seed))
