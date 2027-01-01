"""Applies the right profile at the right time, and puts things back afterwards."""
import asyncio
import json
import os
import time

from .config import FIELDS, STEAM
from .hw import TDP_MAX, TDP_MIN

SLOW_TICK = 5  # seconds between checks when no custom fan curve is running
RESERVE = 0.03  # battery share the playtime target keeps untouched


class Clock:
    def wall(self):
        return time.time()

    def awake(self):
        return time.monotonic()  # stops during suspend

    def boot(self):
        return time.clock_gettime(time.CLOCK_BOOTTIME)  # keeps counting during suspend


class Engine:
    def __init__(self, hw, config, fan, run_dir, log, notify, clock=None):
        self.hw, self.config, self.fan, self.log, self.notify = hw, config, fan, log, notify
        self.clock = clock or Clock()
        # /run is cleared at boot, exactly when the hardware returns to its own defaults.
        self.state_path = os.path.join(run_dir, "originals.json")
        self.originals = self._load_originals()
        self.game = None  # {"appid", "name"}
        self.active, self.reason = STEAM, "default"
        self.errors = []
        self.playtime = None
        self._lock = asyncio.Lock()
        self._applied = None
        self._fan_id = None
        self._slept = None
        self._last_slow = None
        self._samples = None

    # ---- remembering the original values ----------------------------------
    def _load_originals(self):
        try:
            with open(self.state_path) as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save_originals(self):
        tmp = self.state_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(self.originals, f)
        os.replace(tmp, self.state_path)

    def _steps(self):
        """Ordered (key, read, write, restore). SMT first: new CPU threads start with stock settings."""
        hw = self.hw

        def read_gpu():
            level = hw.get_gpu_level()
            return None if level is None else {"level": level, "range": hw.get_gpu_range()}

        def restore_gpu(was):
            if was["level"] == "manual" and was["range"]:
                hw.set_gpu_range(*was["range"])
            else:
                hw.set_gpu_auto(was["level"] if was["level"] != "manual" else "auto")

        return [
            ("smt", hw.get_smt, hw.set_smt, hw.set_smt),
            ("boost", hw.get_boost, hw.set_boost, hw.set_boost),
            ("governor", hw.get_governor, hw.set_governor, hw.set_governor),
            ("epp", hw.get_epp, hw.set_epp, hw.set_epp),
            ("cpu_max", lambda: "uncapped", hw.set_cpu_max, lambda _: hw.set_cpu_max(None)),
            ("gpu", read_gpu, lambda r: hw.set_gpu_range(*r), restore_gpu),
            ("tdp", hw.get_tdp_raw, hw.set_tdp, hw.set_tdp_raw),
        ]

    def _wanted(self, profile):
        want = {k: profile[k] for k in FIELDS if k not in ("gpu_min", "gpu_max", "fan")}
        want["gpu"] = [profile["gpu_min"], profile["gpu_max"]] if profile["gpu_max"] is not None else None
        if self.playtime and self.playtime["tdp"] is not None:
            want["tdp"] = self.playtime["tdp"]
        # These governors manage the preference themselves and reject a custom one.
        governor = want["governor"] or self.hw.get_governor()
        if governor == "performance":
            want["epp"] = None
        return want

    def _apply_hardware(self, want):
        errors = []
        for key, read, write, restore in self._steps():
            value = want.get(key)
            try:
                if value is not None:
                    if key not in self.originals:
                        original = read()
                        if original is None or original == [None, None]:
                            continue  # this Deck has no such control; the UI hides it too
                        self.originals[key] = original
                        self._save_originals()
                    write(value)
                elif key in self.originals:
                    restore(self.originals[key])
                    del self.originals[key]
                    self._save_originals()
            except (OSError, TypeError) as e:
                errors.append(f"{key}: {e}")
        return errors

    def _drifted(self, want):
        """True when something else (usually Steam's own sliders) changed a value we hold."""
        hw = self.hw
        if want["tdp"] is not None and hw.get_tdp() not in (None, want["tdp"]):
            return True
        if want["gpu"] and (hw.get_gpu_level() != "manual" or hw.get_gpu_range() not in (None, want["gpu"])):
            return True
        return any(want[k] is not None and get() not in (None, want[k])
                   for k, get in (("smt", hw.get_smt), ("boost", hw.get_boost)))

    # ---- applying ---------------------------------------------------------
    async def refresh(self, force=False):
        async with self._lock:
            battery = self.hw.battery() or {}
            pid, reason = self.config.resolve(self.game and self.game["appid"], self.hw.on_ac(), battery.get("percent"))
            profile = self.config.data["profiles"][pid]
            want = self._wanted(profile)
            switched = pid != self.active
            self.active, self.reason = pid, reason
            hold = self.config.data["automation"]["hold"]
            if force or want != self._applied or (hold and self._drifted(want)):
                errors = self._apply_hardware(want)
                if errors and errors != self.errors:
                    self.log.warning("profile %s: %s", pid, "; ".join(errors))
                self.errors, self._applied = errors, want
            await self._apply_fan(profile["fan"], force)
        if switched and reason in ("game", "charger", "low_battery") and self.config.data["automation"]["notify"]:
            await self.notify(profile["name"], reason)

    async def _apply_fan(self, curve_id, force):
        points = self.config.data["curves"][curve_id]["points"] if curve_id else None
        if points is None:
            await self.fan.stop()
            self.fan.error = ""
            self._fan_id = None
            return
        # After a sensor failure, stay with SteamOS until the user changes something.
        if self.fan.error and not force and self._fan_id == curve_id:
            return
        if not self.fan.active or self.fan.points != points:
            self._fan_id = curve_id
            try:
                await self.fan.start(points)
            except OSError as e:
                self.fan.error = str(e)
                self.log.warning("fan: %s", e)

    async def release(self):
        """Put every value we changed back."""
        async with self._lock:
            await self.fan.stop()
            self._apply_hardware({})
            self._applied = None
            self.active = STEAM

    # ---- games ------------------------------------------------------------
    async def set_game(self, appid, name):
        new = {"appid": str(appid), "name": str(name)[:100]} if appid else None
        if (new and new["appid"]) != (self.game and self.game["appid"]):
            self.store_insight()
            self.game = new
            self._samples = {"watts": 0.0, "temp": 0.0, "n": 0} if new else None
        await self.refresh()

    def _sample(self, battery):
        """Measure real battery draw per game, only while it is actually draining."""
        if self._samples is None or battery.get("status") != "Discharging" or not battery.get("watts"):
            return
        self._samples["watts"] += battery["watts"]
        self._samples["temp"] += self.hw.temps().get("gpu") or 0
        self._samples["n"] += 1

    def store_insight(self):
        s, game = self._samples, self.game
        minutes = s["n"] * SLOW_TICK / 60 if s else 0
        if not game or minutes < 3:
            return
        insights = self.config.data["insights"]
        old = insights.get(game["appid"], {"watts": 0, "minutes": 0, "temp": 0})
        # Cap the history's weight so new settings show up within a few sessions.
        weight = min(old["minutes"], 180)
        mix = lambda key: round((old[key] * weight + s[key] / s["n"] * minutes) / (weight + minutes), 1)
        insights[game["appid"]] = {"name": game["name"], "watts": mix("watts"), "temp": mix("temp"),
                                   "minutes": round(old["minutes"] + minutes)}
        self.config.save()
        self._samples = {"watts": 0.0, "temp": 0.0, "n": 0}

    # ---- playtime target --------------------------------------------------
    async def start_playtime(self, hours):
        if not self.config.data["enabled"]:
            raise ValueError("Turn Deck Command on first")
        if self.hw.get_tdp() is None:
            raise ValueError("Power limit control is not available")
        hours = max(0.5, min(12.0, float(hours)))
        self.playtime = {"end": self.clock.wall() + hours * 3600, "hours": hours, "tdp": None,
                         "exact": None, "draw": None, "budget": None, "status": "starting", "last": None}
        self._step_playtime(self.hw.battery() or {})
        await self.refresh()

    async def stop_playtime(self):
        self.playtime = None
        await self.refresh()

    def _step_playtime(self, battery):
        p = self.playtime
        now = self.clock.wall()
        if now >= p["end"]:
            self.playtime = None
            return
        if self.hw.on_ac() or battery.get("status") != "Discharging":
            # On the charger there is nothing to save, so hand the limit back.
            p.update(tdp=None, exact=None, status="charging", draw=None)
            return
        if p["last"] is not None and 0 <= now - p["last"] < 9:
            return
        p["last"] = now
        p["draw"] = battery["watts"] if p["draw"] is None else 0.6 * p["draw"] + 0.4 * battery["watts"]
        energy = max(0.0, battery["wh_now"] - RESERVE * battery["wh_full"])
        # Never divide by less than three minutes, or the last moments would spike.
        p["budget"] = energy / max((p["end"] - now) / 3600, 0.05)
        if p["exact"] is None:
            p["exact"] = float(self.hw.get_tdp() or TDP_MAX)
        # Cut quickly, give back slowly: overshooting costs battery, undershooting only waits.
        step = max(-2.0, min(1.0, 0.5 * (p["budget"] - p["draw"])))
        p["exact"] = max(float(TDP_MIN), min(float(TDP_MAX), p["exact"] + step))
        p["tdp"] = round(p["exact"])
        out_of_reach = p["tdp"] <= TDP_MIN and p["draw"] > p["budget"] * 1.1
        p["status"] = "out_of_reach" if out_of_reach else "on_track" if p["draw"] <= p["budget"] * 1.1 else "adjusting"

    def playtime_view(self):
        p = self.playtime
        if not p:
            return None
        return {"hours": p["hours"], "minutes_left": max(0, round((p["end"] - self.clock.wall()) / 60)),
                "tdp": p["tdp"], "status": p["status"],
                "draw": p["draw"] and round(p["draw"], 1), "budget": p["budget"] and round(p["budget"], 1)}

    # ---- main loop --------------------------------------------------------
    async def tick(self):
        awake = self.clock.awake()
        slept = self.clock.boot() - awake
        resumed = self._slept is not None and slept - self._slept > 3
        self._slept = slept
        await self.fan.tick()
        if resumed:
            # Firmware resets limits during suspend, so write everything again.
            self.log.info("resumed from sleep, reapplying")
            await self.refresh(force=True)
            await self.fan.verify()
            await self.on_resume()
        if self._last_slow is None or awake - self._last_slow >= SLOW_TICK - 0.5:
            self._last_slow = awake
            battery = self.hw.battery() or {}
            self._sample(battery)
            if self.playtime:
                self._step_playtime(battery)
            await self.refresh()

    async def on_resume(self):
        """Replaced by the plugin to restore the LED and Wi-Fi choices."""

    async def loop(self):
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                self.log.exception("automation tick failed")
            await asyncio.sleep(1 if self.fan.active else SLOW_TICK)
