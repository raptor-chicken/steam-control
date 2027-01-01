"""Restart one part of SteamOS that stopped working, without rebooting the Deck."""
import asyncio

AUDIO = ("pipewire.service", "pipewire-pulse.service", "wireplumber.service")


class Repair:
    def __init__(self, run, user, uid, sleep=asyncio.sleep):
        self.run, self.user, self.uid, self.sleep = run, user, uid, sleep
        self._lock = asyncio.Lock()

    async def fix(self, what):
        steps = {"sound": self._sound, "wifi": self._wifi, "bluetooth": self._bluetooth}
        if what not in steps:
            raise ValueError("Unknown repair")
        if self._lock.locked():
            raise ValueError("Another restart is still running")
        async with self._lock:
            return await steps[what]()

    async def _settled(self, check, tries):
        for _ in range(tries):
            if await check():
                return True
            await self.sleep(1)
        return False

    async def _as_user(self, *args):
        # The sound services belong to the signed-in user, not to root.
        runtime = f"/run/user/{self.uid}"
        return await self.run("runuser", "-u", self.user, "--", "env", f"XDG_RUNTIME_DIR={runtime}",
                              f"DBUS_SESSION_BUS_ADDRESS=unix:path={runtime}/bus", "systemctl", "--user", *args, timeout=30)

    async def _sound(self):
        await self._as_user("reset-failed", *AUDIO)  # else systemd refuses after several quick restarts
        code, out = await self._as_user("restart", *AUDIO)
        if code != 0:
            raise ValueError(f"Could not restart the sound: {out.strip()[:120]}")

        async def up():
            # With several units, is-active succeeds if any is up, so ask one by one.
            return all([(await self._as_user("is-active", "--quiet", unit))[0] == 0 for unit in AUDIO])
        await self.sleep(1)
        if not await self._settled(up, 8):
            raise ValueError("The sound did not come back. Restart the Deck")
        return "Sound restarted. If a running game stays silent, restart that game"

    async def _wifi(self):
        code, out = await self.run("nmcli", "-t", "radio", "wifi")
        if code != 0:
            raise ValueError("Could not read the Wi-Fi state")
        if out.strip() != "enabled":
            raise ValueError("Wi-Fi is turned off. Turn it on in Steam's settings")
        # A separate unit does both halves, so Wi-Fi comes back on even if the plugin stops midway.
        code, out = await self.run("systemd-run", "--wait", "--collect", "--quiet", "/bin/sh", "-c",
                                   "nmcli radio wifi off; sleep 1; nmcli radio wifi on", timeout=30)
        if code != 0:
            await self.run("nmcli", "radio", "wifi", "on")
            raise ValueError(f"Could not restart Wi-Fi: {out.strip()[:120]}")

        async def up():
            _, state = await self.run("nmcli", "-t", "-f", "STATE", "general")
            return state.strip() == "connected"
        if await self._settled(up, 15):
            return "Wi-Fi restarted and connected"
        return "Wi-Fi restarted, but it is not connected yet"

    async def _bluetooth(self):
        unit = "bluetooth.service"
        if (await self.run("systemctl", "is-active", "--quiet", unit))[0] != 0:
            # It may have crashed, which is just what this button is for.
            await self.run("systemctl", "reset-failed", unit)
        code, out = await self.run("systemctl", "restart", unit, timeout=30)
        if code != 0:
            raise ValueError(f"Could not restart Bluetooth: {out.strip()[:120]}")

        async def up():
            return (await self.run("systemctl", "is-active", "--quiet", unit))[0] == 0
        await self.sleep(1)
        if not await self._settled(up, 5):
            raise ValueError("Bluetooth did not come back. Restart the Deck")
        return "Bluetooth restarted. Your devices reconnect in a moment"
