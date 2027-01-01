"""Auto power: find the lowest power limit that still gives a game what it asks for.

The signal is how busy the GPU and the busiest CPU thread are. A game with a frame
limit leaves them idle part of the time, so the limit can come down until they are
fairly busy. When either runs flat out the game wants more, and the limit goes up
at once. Going down is slow and careful, going up is fast: a little wasted battery
is better than a stutter.
"""
from .hw import TDP_MAX

AUTO_MIN = 4      # below this even menus stutter
BUSY, IDLE = 90, 70
FULL = 95
SETTLE = 4        # seconds to watch a new limit before lowering it again
TOO_LOW = 20      # needing more this soon after a cut means the cut went too far


class AutoPower:
    def __init__(self):
        self.reset()

    def reset(self):
        self.level = None      # watts, None until the first reading
        self._smooth = None
        self._full = 0         # readings in a row at full load
        self._changed = 0.0
        self._cut = None       # when the limit was last lowered
        self._steady = None    # the last limit that suited the game for a while
        self._floor, self._floor_until, self._wait = AUTO_MIN, 0.0, 0

    def _set(self, level, now):
        self.level, self._changed, self._smooth, self._full = level, now, None, 0

    def step(self, load, ceiling, now):
        """One reading per second. Returns the limit to use."""
        ceiling = ceiling or TDP_MAX
        if load is None:
            self.reset()  # without a reading the only safe answer is full power
            return ceiling
        if self.level is None or self.level > ceiling:
            self._set(ceiling, now)
        elif self.level < min(AUTO_MIN, ceiling):  # left over from a lower ceiling
            self._set(min(AUTO_MIN, ceiling), now)
        self._smooth = load if self._smooth is None else 0.6 * self._smooth + 0.4 * load
        self._full = self._full + 1 if load >= FULL else 0
        if self._full >= 2 or (self._smooth >= BUSY and now - self._changed >= 2):
            if self.level < ceiling:
                if self._cut is not None and now - self._cut < TOO_LOW:
                    # Don't try that limit again for a while, and wait longer each time.
                    self._wait = min(300, self._wait * 2 or 30)
                    self._floor, self._floor_until = min(self.level + 1, ceiling), now + self._wait
                self._cut = None
                up = self.level + (3 if self._full >= 2 else 1)
                self._set(min(ceiling, max(up, self._steady or 0)), now)
        elif now - self._changed >= SETTLE and self._smooth < IDLE:
            lowest = min(ceiling, self._floor if now < self._floor_until else AUTO_MIN)
            if self.level > lowest:
                self._cut = now
                self._set(max(lowest, self.level - (2 if self._smooth < 45 else 1)), now)
        if now - self._changed >= TOO_LOW:
            self._steady = self.level
        return self.level
