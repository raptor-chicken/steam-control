"""Custom fan curves with several independent safety nets.

Valve's jupiter-fan-control service normally drives the fan. While a custom
curve is active we stop (never disable) that service, so a reboot always brings
it back. A small watchdog unit, outside this process, restores Valve's control
if we crash or hang.
"""
import asyncio
import os
import time
from collections import deque

from .hw import Hw

SERVICE = "jupiter-fan-control.service"
GUARD = "deck-command-fan-guard"

MAX_RPM = 7300
# fan1_target=0 means "let the firmware decide", NOT "off". Valve uses 10 for off.
OFF_RPM = 10
MIN_ON_SECONDS = 120
CRITICAL_TEMP = 90
VERIFY_SECONDS = 60

TEMPS = [45, 55, 65, 70, 75, 80, 85, 90]
# The lowest speed we accept at each temperature, whatever the user draws.
FLOORS = {75: 2000, 80: 3000, 85: 4500, 90: MAX_RPM}

# $1 heartbeat file, $2 fan1_target, $3 "1" when Valve's service should run again.
GUARD_SCRIPT = f"""
bad=0
while [ "$bad" -lt 3 ]; do
  sleep "${{GUARD_INTERVAL:-5}}"
  beat=$(stat -c %Y "$1" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - beat )) -gt 15 ]; then bad=$((bad + 1)); else bad=0; fi
done
echo 0 > "$2"
if [ "$3" = 1 ]; then systemctl start {SERVICE}; fi
"""


def clean_points(points):
    """Validate a curve: fixed temperatures, safe floors, never falling."""
    values = {int(t): int(r) for t, r in points}
    if sorted(values) != TEMPS:
        raise ValueError("A fan curve needs one speed for each temperature")
    out, last = [], 0
    for t in TEMPS:
        last = max(last, FLOORS.get(t, 0), min(MAX_RPM, max(0, values[t])))
        out.append([t, last])
    return out


def curve_rpm(points, temp):
    if temp >= CRITICAL_TEMP:
        return MAX_RPM
    if temp <= points[0][0]:
        return points[0][1]
    for (t0, r0), (t1, r1) in zip(points, points[1:]):
        if temp <= t1:
            return round(r0 + (r1 - r0) * (temp - t0) / (t1 - t0))
    return MAX_RPM


def ssd_rpm(temp):
    """Valve's stock SSD curve, kept as a minimum so a quiet curve can't cook the drive."""
    if temp is None or temp < 55:
        return 0
    return min(MAX_RPM, max(0, round(4.57 * temp * temp - 531 * temp + 17394)))


class Fan:
    def __init__(self, hw: Hw, run, run_dir, clock=time.monotonic):
        self.hw, self.run, self.clock = hw, run, clock
        self.heartbeat = os.path.join(run_dir, "fan-heartbeat")
        self.points = None
        self.error = ""
        self.target = None
        self.had_service = False
        self._lock = asyncio.Lock()
        self._reset()

    def _reset(self):
        self._samples = deque(maxlen=5)
        self._held = 0.0
        self._on_since = None
        self._failures = 0
        self._last_tick = None
        self._verified = None
        self.target = None

    @property
    def active(self):
        return self.points is not None

    def _beat(self):
        with open(self.heartbeat, "w") as f:
            f.write("ok")

    async def _take(self):
        """Stop Valve's service, but only once the watchdog is confirmed running."""
        self._beat()
        code, _ = await self.run("systemctl", "is-active", "--quiet", SERVICE)
        # Only ever switch this on here: when we take over a second time the service is
        # already stopped by us, and it must still be restarted at the end.
        if code == 0:
            self.had_service = True
        await self.run("systemctl", "stop", f"{GUARD}.service")
        target = str(self.hw.path(f"{self.hw.fan_dir()}/fan1_target"))
        code, out = await self.run(
            "systemd-run", f"--unit={GUARD}", "--collect", "--quiet",
            "/bin/sh", "-c", GUARD_SCRIPT, "guard", self.heartbeat, target, "1" if self.had_service else "0")
        if code != 0:
            raise OSError(f"Could not start the fan watchdog: {out.strip()[:120]}")
        if self.had_service:
            code, out = await self.run("systemctl", "stop", SERVICE)
            if code != 0:
                await self.run("systemctl", "stop", f"{GUARD}.service")
                raise OSError("Could not pause the SteamOS fan service")

    async def start(self, points):
        ok, reason = self.hw.fan_support()
        if not ok:
            raise OSError(reason)
        points = clean_points(points)
        async with self._lock:
            if not self.active:
                self.had_service = False
                await self._take()
                self._reset()
                self._verified = self.clock()
            self.points = points
            self.error = ""
            await self._tick()

    async def stop(self):
        async with self._lock:
            await self._stop()

    async def verify(self):
        """Take the fan back if the watchdog died or something restarted Valve's service."""
        async with self._lock:
            if self.active:
                await self._verify()

    async def _verify(self):
        self._verified = self.clock()
        service, _ = await self.run("systemctl", "is-active", "--quiet", SERVICE)
        guard, _ = await self.run("systemctl", "is-active", "--quiet", f"{GUARD}.service")
        if service == 0 or guard != 0:
            await self._take()

    async def _stop(self):
        if not self.active:
            return
        self.points = None
        self._reset()
        try:
            self.hw.set_fan_target(0)
        except OSError:
            pass
        if self.had_service:
            await self.run("systemctl", "start", SERVICE)
        await self.run("systemctl", "stop", f"{GUARD}.service")

    async def recover(self):
        """After a crash the watchdog may still be counting down; take the clean path now."""
        code, _ = await self.run("systemctl", "is-active", "--quiet", f"{GUARD}.service")
        if code == 0:
            try:
                self.hw.set_fan_target(0)
            except OSError:
                pass  # the service below sets the speed itself
            await self.run("systemctl", "start", SERVICE)
            await self.run("systemctl", "stop", f"{GUARD}.service")

    def compute(self, temps, charging, now):
        hot = [t for t in (temps.get("gpu"), temps.get("cpu")) if t is not None]
        if not hot:
            raise OSError("temperature sensors are unreadable")
        peak = max(hot)
        self._samples.append(peak)
        smooth = sum(self._samples) / len(self._samples)
        # Rise at once, fall only after a 3 degree drop, so the fan does not hunt.
        if smooth > self._held or self._held - smooth > 3:
            self._held = smooth
        # A real spike skips the smoothing.
        effective = peak if peak >= 85 else self._held
        rpm = max(curve_rpm(self.points, effective), ssd_rpm(temps.get("ssd")))

        spin = 2000 if self.hw.board() == "Galileo" else 1500
        if charging:
            rpm = max(rpm, spin)
        if rpm < spin:
            recently_on = self._on_since is not None and now - self._on_since < MIN_ON_SECONDS
            rpm = spin if rpm >= spin / 2 or recently_on else OFF_RPM
        if rpm >= spin:
            self._on_since = self._on_since if self._on_since is not None else now
        else:
            self._on_since = None
        return min(MAX_RPM, rpm)

    async def tick(self):
        async with self._lock:
            if self.active:
                await self._tick()

    async def _tick(self):
        now = self.clock()
        self._beat()
        try:
            # A long gap means the watchdog may have handed the fan back already.
            stalled = self._last_tick is not None and now - self._last_tick > 10
            if stalled or now - self._verified >= VERIFY_SECONDS:
                await self._verify()
            self._last_tick = now
            battery = self.hw.battery() or {}
            rpm = self.compute(self.hw.temps(), battery.get("status") == "Charging", now)
            self.hw.set_fan_target(rpm)
            self.target, self._failures = rpm, 0
        except OSError as e:
            self._failures += 1
            if self._failures >= 3:
                await self._stop()
                self.error = f"Custom fan curve stopped: {e}. SteamOS is controlling the fan."
