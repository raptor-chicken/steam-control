import asyncio
import os
import re
import time

import decky

from deck_command.config import Config, clean_appid
from deck_command.engine import Engine
from deck_command.fan import FLOORS, Fan
from deck_command.games import Games
from deck_command.hw import Hw
from deck_command.proc import run
from deck_command.repair import Repair
from deck_command.updates import Updates

RUN_DIR = "/run/deck-command"
DAY = 24 * 3600


class Wifi:
    """Wi-Fi power saving, through the iw tool."""
    async def _device(self):
        _, out = await run("iw", "dev")
        found = re.search(r"Interface (\S+)", out)
        return found.group(1) if found else None

    async def get(self):
        device = await self._device()
        if not device:
            return None
        _, out = await run("iw", "dev", device, "get", "power_save")
        return "on" in out.lower().split() if "power save" in out.lower() else None

    async def set(self, on):
        device = await self._device()
        if not device:
            return False
        code, out = await run("iw", "dev", device, "set", "power_save", "on" if on else "off")
        if code != 0:
            decky.logger.warning("wifi: %s", out.strip())
        return code == 0


class Plugin:
    # ---- lifecycle --------------------------------------------------------
    async def _main(self):
        os.makedirs(RUN_DIR, mode=0o755, exist_ok=True)
        self.hw = Hw()
        self.config = Config(os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json"), self.hw.board() == "Galileo")
        self.games = Games(decky.DECKY_USER_HOME)
        self.fan = Fan(self.hw, run, RUN_DIR)
        self.engine = Engine(self.hw, self.config, self.fan, RUN_DIR, decky.logger, self._notify, wifi=Wifi())
        self.engine.on_bad_sleep = self._bad_sleep
        self.engine.on_resume = self._restore_extras
        self.repair = Repair(run, decky.DECKY_USER, os.stat(decky.DECKY_USER_HOME).st_uid)
        self.updates = Updates(decky.DECKY_PLUGIN_DIR, decky.DECKY_PLUGIN_RUNTIME_DIR, run)
        self.updates.clean()
        await self.fan.recover()
        await self._restore_extras()
        loop = asyncio.get_running_loop()
        self._tasks = [loop.create_task(self.engine.loop()), loop.create_task(self._watch_updates())]
        decky.logger.info("Deck Command ready on %s", self.hw.model())

    async def _unload(self):
        for task in getattr(self, "_tasks", []):
            task.cancel()
        await asyncio.gather(*getattr(self, "_tasks", []), return_exceptions=True)
        if hasattr(self, "engine"):
            try:
                self.engine.store_insight()
            finally:
                await self.engine.release()
        decky.logger.info("Deck Command unloaded, hardware restored")

    async def _notify(self, profile, reason):
        await decky.emit("profile_switched", profile, reason)

    async def _bad_sleep(self, used, minutes):
        await decky.emit("bad_sleep", used, minutes)

    def _wifi_choice(self):
        """Wi-Fi power saving as it should be now, or None to leave it alone."""
        return False if "wifi" in self.engine.originals else self.config.data["wifi_powersave"]

    async def _restore_extras(self):
        """The LED and Wi-Fi power saving reset on reboot and resume."""
        led, wifi = self.config.data["led"], self._wifi_choice()
        if led is not None and self.hw.get_led() not in (None, led):
            try:
                self.hw.set_led(led)
            except OSError as e:
                decky.logger.warning("led: %s", e)
        if wifi is not None:
            await self.engine.wifi.set(wifi)

    # ---- state ------------------------------------------------------------
    async def get_state(self):
        d, e = self.config.data, self.engine
        return {
            "config": d,
            "caps": self.hw.capabilities(),
            "builtin": self.config.builtin_view(),
            "floors": FLOORS,
            "active": e.active,
            "reason": e.reason,
            "game": e.game,
            "errors": e.errors,
            "warning": self.config.warning,
            "fan": {"active": self.fan.active, "target": self.fan.target, "error": self.fan.error},
            "playtime": e.playtime_view(),
            "update": self.updates.view(),
            "charge_limit": self.hw.get_charge_limit(),
            "led": self.hw.get_led(),
        }

    async def get_telemetry(self):
        sleeps = self.config.data["sleeps"]
        return {**self.hw.telemetry(), "last_sleep": sleeps[-1]["end"] if sleeps else None, "fan_target": self.fan.target, "playtime": self.engine.playtime_view(),
                "active": self.engine.active, "reason": self.engine.reason, "auto": self.engine.auto_active()}

    async def check_profile(self):
        """Reads every setting of the profile in use back from the hardware."""
        return {"active": self.engine.active, "checks": await self.engine.checks()}

    async def _changed(self):
        await self.engine.refresh(force=True)
        return await self.get_state()

    # ---- profiles ---------------------------------------------------------
    async def set_enabled(self, enabled):
        self.config.data["enabled"] = bool(enabled)
        self.config.save()
        if not enabled:
            self.engine.playtime = None
        return await self._changed()

    async def set_running_game(self, appid, name):
        await self.engine.set_game(clean_appid(appid) if appid else None, name)
        return await self.get_state()

    async def set_default_profile(self, pid):
        self.config.set_default(pid)
        return await self._changed()

    async def set_game_profile(self, appid, name, pid):
        self.config.set_game(appid, name, pid)
        return await self._changed()

    async def set_game_levels(self, appid, name, levels):
        self.config.set_levels(appid, name, levels)
        return await self.get_state()

    async def save_profile(self, pid, data):
        self.config.save_profile(pid, data)
        return await self._changed()

    async def delete_profile(self, pid):
        self.config.delete_profile(pid)
        return await self._changed()

    async def reset_profile(self, pid):
        self.config.reset_profile(pid)
        return await self._changed()

    async def save_curve(self, cid, name, points):
        self.config.save_curve(cid, name, points)
        return await self._changed()

    async def delete_curve(self, cid):
        self.config.delete_curve(cid)
        return await self._changed()

    async def set_automation(self, changes):
        self.config.set_automation(changes)
        return await self._changed()

    async def reset_settings(self):
        self.engine.playtime = None
        self.config.reset()
        return await self._changed()

    # ---- battery ----------------------------------------------------------
    async def set_charge_limit(self, percent):
        self.hw.set_charge_limit(percent)
        return await self.get_state()

    async def start_playtime(self, hours):
        await self.engine.start_playtime(hours)
        return await self.get_state()

    async def stop_playtime(self):
        await self.engine.stop_playtime()
        return await self.get_state()

    async def set_led(self, percent):
        self.hw.set_led(percent)
        self.config.data["led"] = max(0, min(100, int(percent)))
        self.config.save()
        return await self.get_state()

    # ---- games ------------------------------------------------------------
    def _require_not_running(self, appid):
        if self.engine.game and self.engine.game["appid"] == clean_appid(appid):
            raise ValueError("Close the game first")

    async def _storage(self, appid, action=None):
        """Folder scans can take seconds, so they run off the event loop."""
        if action:
            self._require_not_running(appid)
            decky.logger.info("%s for %s", action.__name__, clean_appid(appid))
            await asyncio.to_thread(action, appid)
        return await asyncio.to_thread(self.games.storage, appid)

    async def list_games(self):
        return await asyncio.to_thread(self.games.installed)

    async def game_storage(self, appid):
        return await self._storage(appid)

    async def clear_shaders(self, appid):
        return await self._storage(appid, self.games.clear_shaders)

    async def reset_prefix(self, appid):
        return await self._storage(appid, self.games.reset_prefix)

    async def restore_prefix(self, appid):
        return await self._storage(appid, self.games.restore_prefix)

    async def delete_prefix_backup(self, appid):
        return await self._storage(appid, self.games.delete_backup)

    async def storage_overview(self):
        return await asyncio.to_thread(self.games.overview)

    async def clean_leftovers(self):
        await asyncio.to_thread(self.games.clean_leftovers)
        return await self.storage_overview()

    # ---- updates ----------------------------------------------------------
    async def _daily_update_check(self):
        """One notification per new version. Wall-clock time, so sleep counts too."""
        u, settings = self.updates, self.config.data["updates"]
        if not u.repo or not settings["auto"] or (u.checked is not None and 0 <= time.time() - u.checked < DAY):
            return
        try:
            await u.check(time.time())
        except ValueError as e:
            decky.logger.info("update check: %s", e)
            return
        if u.found and settings["notified"] != u.found["version"]:
            settings["notified"] = u.found["version"]
            self.config.save()
            await decky.emit("update_available", u.found["version"])

    async def _watch_updates(self):
        await asyncio.sleep(60)  # let Wi-Fi connect after boot
        while True:
            try:
                await self._daily_update_check()
            except Exception:
                decky.logger.exception("update check failed")
            await asyncio.sleep(1800)

    async def check_update(self):
        await self.updates.check(time.time())
        return await self.get_state()

    async def prepare_update(self):
        return await self.updates.prepare()

    async def set_auto_update(self, on):
        self.config.data["updates"]["auto"] = bool(on)
        self.config.save()
        return await self.get_state()

    # ---- system -----------------------------------------------------------
    async def system_info(self):
        wifi = await self.engine.wifi.get()
        code, _ = await run("systemctl", "is-active", "--quiet", "sshd.service")
        return {**self.hw.info(), "wifi_powersave": wifi, "wifi_held": "wifi" in self.engine.originals,
                "ssh": code == 0, "version": decky.DECKY_PLUGIN_VERSION}

    async def set_wifi_powersave(self, on):
        if "wifi" in self.engine.originals:
            raise ValueError("The profile in use keeps Wi-Fi awake")
        if not await self.engine.wifi.set(bool(on)):
            raise ValueError("Could not change Wi-Fi power saving")
        self.config.data["wifi_powersave"] = bool(on)
        self.config.save()
        return await self.system_info()

    async def fix(self, what):
        decky.logger.info("restarting %s", what)
        message = await self.repair.fix(what)
        if what == "wifi" and self._wifi_choice() is not None:
            await self.engine.wifi.set(self._wifi_choice())
        return message

    async def set_ssh(self, on):
        code, out = await run("systemctl", "enable" if on else "disable", "--now", "sshd.service")
        if code != 0:
            raise ValueError(f"Could not change SSH: {out.strip()[:120]}")
        return await self.system_info()
