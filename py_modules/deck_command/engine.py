"""Applies the right profile at the right time, and puts things back afterwards."""
import asyncio
import json
import os
import time

from .auto import AutoPower
from .config import FIELDS, STEAM
from .hw import TDP_MAX, TDP_MIN

SLOW_TICK = 5  # seconds between checks when no custom fan curve is running
RETRY_MAX = 300  # longest wait, in seconds, before trying a failed setting again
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
        self.playtime = None
        self.auto = AutoPower()
        self._lock = asyncio.Lock()
        self._applied = None
        self._failed = {}  # setting -> message, or None when it just could not be read
        self._retry_wait, self._retry_at = SLOW_TICK, 0.0
        self._fan_id = None
        self._slept = None
        self._last_slow = None
        self._samples = None

    @property
    def errors(self):
        return [f"{key}: {message}" for key, message in self._failed.items() if message]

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
        if self.auto_active() and self.auto.level is not None:
            want["tdp"] = min(want["tdp"], self.auto.level)
        # These governors manage the preference themselves and reject a custom one.
        governor = want["governor"] or self.hw.get_governor()
        if governor == "performance":
            want["epp"] = None
        return want

    def _apply_hardware(self, want, only=None):
        """Write every setting, or just those in `only`, and note what failed."""
        for key, read, write, restore in self._steps():
            if only and key not in only:
                continue
            self._failed.pop(key, None)
            value = want.get(key)
            try:
                if value is not None:
                    if key not in self.originals:
                        original = read()
                        if original is None:
                            # Usually this Deck has no such control, and the UI hides it too.
                            self._failed[key] = None
                            continue
                        self.originals[key] = original
                        self._save_originals()
                    write(value)
                elif key in self.originals:
                    restore(self.originals[key])
                    del self.originals[key]
                    self._save_originals()
            except (OSError, TypeError) as e:
                self._failed[key] = str(e)
        if self._failed:
            self._retry_at = self.clock.awake() + self._retry_wait
            self._retry_wait = min(RETRY_MAX, self._retry_wait * 2)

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
            pid, reason = self.config.resolve(self.game and self.game["appid"], self.hw.on_ac(), battery.get("percent"),
                                              self.hw.docked())
            profile = self.config.data["profiles"][pid]
            switched = pid != self.active
            if switched:
                self.auto.reset()
            self.active, self.reason = pid, reason
            want = self._wanted(profile)
            hold = self.config.data["automation"]["hold"]
            before = self.errors
            if force or want != self._applied:
                self._retry_wait = SLOW_TICK
                self._apply_hardware(want)
            elif hold and self._drifted(want):
                self._apply_hardware(want)
            elif self._failed and self.clock.awake() >= self._retry_at:
                # CPU threads that come back on start with stock settings, so then redo everything.
                self._apply_hardware(want, None if "smt" in self._failed else set(self._failed))
            self._applied = want
            if self.errors and self.errors != before:
                self.log.warning("profile %s: %s", pid, "; ".join(self.errors))
            await self._apply_fan(profile["fan"], force)
        if switched and reason in ("game", "docked", "charger", "low_battery") and self.config.data["automation"]["notify"]:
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
            for _ in range(4):
                self._apply_hardware({})
                if not self._failed:
                    break
                await asyncio.sleep(0.25)
            if self._failed:
                self.log.warning("could not restore: %s", "; ".join(self.errors))
            self._applied = None
            self.active = STEAM

    # ---- games ------------------------------------------------------------
    async def set_game(self, appid, name):
        new = {"appid": str(appid), "name": str(name)[:100]} if appid else None
        if (new and new["appid"]) != (self.game and self.game["appid"]):
            self.store_insight()
            self.game = new
            self.auto.reset()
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
        self._samples = {"watts": 0.0, "temp": 0.0, "n": 0}
        try:
            self.config.save()
        except OSError as e:  # statistics must never get in the way of switching or restoring
            self.log.warning("could not save power use: %s", e)

    # ---- auto power -------------------------------------------------------
    def auto_active(self):
        """Only while a game runs: menus would teach it nothing."""
        return bool(self.game) and self.config.data["profiles"].get(self.active, {}).get("auto", False)

    async def _step_auto(self, now):
        before = self.auto.level
        ceiling = self.config.data["profiles"][self.active]["tdp"]
        if self.playtime and self.playtime["tdp"] is not None:
            ceiling = min(ceiling, self.playtime["tdp"])
        try:
            self.auto.step(self.hw.load(), ceiling, now)
        except Exception:
            self.log.exception("auto power failed, using the full limit")
            self.auto.reset()
        if self.auto.level != before:
            await self._write_tdp()

    async def _write_tdp(self):
        """Auto power changes the limit often, so touch nothing but the limit."""
        async with self._lock:
            want = self._wanted(self.config.data["profiles"][self.active])
            if self._applied and {**self._applied, "tdp": want["tdp"]} == want:
                if want["tdp"] != self._applied["tdp"]:
                    self._apply_hardware(want, {"tdp"})
                    self._applied = want
                return
        await self.refresh()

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
            self.auto.reset()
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
        if self.auto_active():
            await self._step_auto(awake)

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
            await asyncio.sleep(1 if self.fan.active or self.auto_active() else SLOW_TICK)
