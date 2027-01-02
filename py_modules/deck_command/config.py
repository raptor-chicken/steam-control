"""Saved settings: defaults, validation, and choosing which profile applies."""
import copy
import json
import os
import re

from .fan import TEMPS, clean_points
from .hw import GPU_MAX, GPU_MIN, TDP_MAX, TDP_MIN

STEAM = "steam"  # the built-in "leave everything to Steam" profile

# A profile field set to None is left to Steam.
FIELDS = ("tdp", "gpu_min", "gpu_max", "boost", "smt", "cpu_max", "governor", "epp", "fan")
SLEEPS = 14  # how many sleeps to remember
LEVEL_DEVICES = 8  # sound outputs remembered per game


def _profile(name, **values):
    return {"name": name, **{f: values.get(f) for f in FIELDS}, "auto": values.get("auto", False),
            "wifi_awake": values.get("wifi_awake", False)}


def _curve(name, *rpms):
    return {"name": name, "points": clean_points(list(zip(TEMPS, rpms)))}


# What each built-in profile is for, shown next to it.
# Shown on Home, where each has to fit one line.
ABOUT = {
    STEAM: "Changes nothing. Steam's settings apply.",
    "eco": "Light 2D games. Longest battery life.",
    "balanced": "Most games. A bit slower, but lasts longer.",
    "performance": "Heavy 3D games. Full power, drains fastest.",
    "streaming": "Streaming games or video. Steadier Wi-Fi.",
    "emulation": "Emulators. Gives the processor more power.",
    "auto": "Any game. Finds the least power it needs.",
}


def builtin_profiles(oled=False):
    """A profile only sets what it is about and leaves the rest to Steam.

    The OLED Deck's newer chip draws less at the same limit, so its low limits are a watt higher.
    Built-in profiles leave the fan to SteamOS; a custom curve is always the user's choice."""
    more = 1 if oled else 0
    return {
        STEAM: _profile("Steam default"),
        "eco": _profile("Eco", tdp=5 + more, gpu_min=200, gpu_max=800, boost=False, epp="power"),
        "balanced": _profile("Balanced", tdp=10 + more),
        "performance": _profile("Performance", tdp=15, boost=True, epp="performance"),
        "streaming": _profile("Streaming", tdp=5 + more, gpu_min=200, gpu_max=800, boost=False, epp="balance_power",
                              wifi_awake=True),
        "emulation": _profile("Emulation", tdp=12 + more, gpu_min=200, gpu_max=1200, boost=True, epp="performance"),
        "auto": _profile("Auto power", tdp=15, auto=True),
    }


# The built-in profiles of versions 1.0 to 1.3. Copies nobody changed move on to the current ones.
OLD_BUILTINS = {
    "eco": _profile("Eco", tdp=5, gpu_min=200, gpu_max=800, boost=False, epp="power"),
    "balanced": _profile("Balanced", tdp=10, boost=True, epp="balance_performance"),
    "performance": _profile("Performance", tdp=15, gpu_min=200, gpu_max=1600, boost=True, epp="balance_performance"),
    "streaming": _profile("Streaming", tdp=5, gpu_min=200, gpu_max=600, boost=False, epp="power"),
    "emulation": _profile("Emulation", tdp=12, gpu_min=200, gpu_max=1100, boost=True, epp="performance"),
    "auto": _profile("Auto power", tdp=15, auto=True),
}

DEFAULTS = {
    "version": 3,
    "enabled": True,
    "default_profile": STEAM,
    "profiles": builtin_profiles(),
    "curves": {
        #                 45    55    65    70    75    80    85    90
        "quiet": _curve("Quiet", 0, 1500, 2200, 2700, 3300, 4200, 5500, 7300),
        "even": _curve("Even", 1500, 2000, 3000, 3600, 4300, 5200, 6300, 7300),
        "cool": _curve("Cool", 2000, 2800, 4000, 4800, 5600, 6400, 7000, 7300),
    },
    "automation": {"ac_profile": None, "dock_profile": None, "low_profile": None, "low_percent": 20, "hold": True,
                   "notify": True, "sleep_warn": True},
    "games": {},      # appid -> {"name", "profile"}
    "levels": {},     # appid -> {"name", "brightness", "volumes": {output name: volume}}
    "insights": {},   # appid -> {"name", "watts", "minutes", "temp"}
    "profile_use": {},  # profile id -> {"watts", "minutes"}, measured in games on battery
    "sleeps": [],       # oldest first: {"end", "minutes", "used", "game"}
    "updates": {"auto": True, "notified": ""},
    "led": None,
    "wifi_powersave": None,
}


def _ranged(value, low, high, label):
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a number")
    return max(low, min(high, int(value)))


def clean_name(name):
    name = re.sub(r"\s+", " ", str(name or "")).strip()[:32]
    if not name:
        raise ValueError("Enter a name")
    return name


def clean_appid(appid):
    appid = str(appid)
    if not re.fullmatch(r"[0-9]{1,20}", appid) or int(appid) == 0:
        raise ValueError("Invalid game ID")
    return appid


def clean_levels(name, levels):
    def share(value):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1:
            raise ValueError("Levels go from 0 to 1")
        return round(float(value), 3)

    brightness, volumes = levels.get("brightness"), levels.get("volumes") or {}
    return {"name": str(name)[:100], "brightness": None if brightness is None else share(brightness),
            "volumes": {str(k)[:100]: share(v) for k, v in list(volumes.items())[-LEVEL_DEVICES:]}}


def clean_sleeps(sleeps):
    return [{"end": int(s["end"]), "minutes": int(s["minutes"]), "used": round(float(s["used"]), 1),
             "game": str(s["game"])[:100]} for s in sleeps][-SLEEPS:]


def clean_profile(data, curves):
    def boolean(key):
        value = data.get(key)
        return None if value is None else bool(value)

    def word(key):
        value = data.get(key)
        if value is not None and not re.fullmatch(r"[a-z_]{1,32}", str(value)):
            raise ValueError(f"Invalid {key}")
        return value

    low = _ranged(data.get("gpu_min"), GPU_MIN, GPU_MAX, "GPU minimum")
    high = _ranged(data.get("gpu_max"), GPU_MIN, GPU_MAX, "GPU maximum")
    if low is not None or high is not None:
        low, high = low or GPU_MIN, high or GPU_MAX
        low = min(low, high)
    fan, auto = data.get("fan"), bool(data.get("auto"))
    tdp = _ranged(data.get("tdp"), TDP_MIN, TDP_MAX, "Power limit")
    return {
        "name": clean_name(data.get("name")),
        # With auto on, tdp is the most it may use.
        "tdp": TDP_MAX if auto and tdp is None else tdp, "auto": auto,
        "wifi_awake": bool(data.get("wifi_awake")),
        "gpu_min": low, "gpu_max": high,
        "boost": boolean("boost"), "smt": boolean("smt"),
        "cpu_max": _ranged(data.get("cpu_max"), 400, 6000, "CPU maximum"),
        "governor": word("governor"), "epp": word("epp"),
        "fan": fan if fan in curves else None,
    }


class Config:
    def __init__(self, path, oled=False):
        self.path = path
        self.warning = ""
        self.builtins = builtin_profiles(oled)
        self.data = self._defaults()
        self._load()

    def _defaults(self):
        return {**copy.deepcopy(DEFAULTS), "profiles": copy.deepcopy(self.builtins)}

    def reset(self):
        self.data = self._defaults()
        self.warning = ""
        self.save()

    def _load(self):
        try:
            with open(self.path, encoding="utf-8") as f:
                saved = json.load(f)
            merged = self._defaults()
            for key in merged:
                if key in ("automation", "updates"):
                    merged[key].update({k: v for k, v in saved.get(key, {}).items() if k in merged[key]})
                elif key in saved and key != "version":
                    merged[key] = saved[key]
            merged["curves"] = {k: {"name": clean_name(c["name"]), "points": clean_points(c["points"])}
                                for k, c in merged["curves"].items()}
            merged["profiles"] = {k: clean_profile(p, merged["curves"]) for k, p in merged["profiles"].items()}
            if saved.get("version", 1) < 2:  # settings from before auto power existed
                merged["profiles"].setdefault("auto", copy.deepcopy(self.builtins["auto"]))
            if saved.get("version", 1) < 3:
                for pid, old in OLD_BUILTINS.items():
                    if merged["profiles"].get(pid) == old:
                        merged["profiles"][pid] = copy.deepcopy(self.builtins[pid])
            merged["sleeps"] = clean_sleeps(merged["sleeps"])
            merged["profile_use"] = {p: {"watts": float(u["watts"]), "minutes": int(u["minutes"])}
                                     for p, u in merged["profile_use"].items() if p in merged["profiles"]}
            merged["levels"] = {clean_appid(a): clean_levels(g["name"], g) for a, g in merged["levels"].items()}
            merged["profiles"][STEAM] = copy.deepcopy(self.builtins[STEAM])
            self.data = merged
            self._drop_dangling()
        except FileNotFoundError:
            pass
        except (ValueError, KeyError, TypeError, AttributeError):
            # Keep the unreadable file for the user and start from safe defaults.
            self.data = self._defaults()
            self.warning = "Saved settings were damaged, so defaults were loaded. The old file was kept."
            os.replace(self.path, self.path + ".damaged")

    def save(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def _drop_dangling(self):
        """Remove references to profiles that no longer exist."""
        d, known = self.data, self.data["profiles"]
        if d["default_profile"] not in known:
            d["default_profile"] = STEAM
        for key in ("ac_profile", "dock_profile", "low_profile"):
            if d["automation"][key] not in known:
                d["automation"][key] = None
        d["games"] = {a: g for a, g in d["games"].items() if g.get("profile") in known}
        d["profile_use"] = {p: u for p, u in d["profile_use"].items() if p in known}

    def _require_profile(self, pid):
        if pid not in self.data["profiles"]:
            raise ValueError("That profile no longer exists")
        return pid

    @staticmethod
    def _new_id(name, taken):
        base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "item"
        candidate, n = base, 2
        while candidate in taken:
            candidate, n = f"{base}-{n}", n + 1
        return candidate

    def save_profile(self, pid, data):
        if pid == STEAM:
            raise ValueError("Steam default can't be edited")
        profile = clean_profile(data, self.data["curves"])
        # Built-in ids stay reserved, so restoring a deleted one never replaces somebody's own profile.
        pid = self._require_profile(pid) if pid else self._new_id(profile["name"], {**self.data["profiles"], **self.builtins})
        before = self.data["profiles"].get(pid)
        if before and {**before, "name": ""} != {**profile, "name": ""}:
            self.data["profile_use"].pop(pid, None)  # measured with other settings
        self.data["profiles"][pid] = profile
        self.save()
        return pid

    def reset_profile(self, pid):
        """One built-in profile as it came, or with None every built-in one that was deleted."""
        if pid is None:
            # Built-in ones first, in their own order, then the user's.
            mine = self.data["profiles"]
            self.data["profiles"] = {**{p: mine.get(p) or copy.deepcopy(b) for p, b in self.builtins.items()}, **mine}
        elif pid in self.builtins:
            self.data["profiles"][self._require_profile(pid)] = copy.deepcopy(self.builtins[pid])
            self.data["profile_use"].pop(pid, None)
        else:
            raise ValueError("Only built-in profiles can be reset")
        self.save()

    def builtin_view(self):
        mine = self.data["profiles"]
        return {"about": ABOUT, "missing": [p for p in self.builtins if p not in mine],
                "changed": [p for p, b in self.builtins.items() if p in mine and mine[p] != b]}

    def delete_profile(self, pid):
        if pid == STEAM:
            raise ValueError("Steam default can't be deleted")
        self.data["profiles"].pop(self._require_profile(pid))
        self._drop_dangling()
        self.save()

    def save_curve(self, cid, name, points):
        curve = {"name": clean_name(name), "points": clean_points(points)}
        if cid and cid not in self.data["curves"]:
            raise ValueError("That fan curve no longer exists")
        cid = cid or self._new_id(curve["name"], self.data["curves"])
        self.data["curves"][cid] = curve
        self.save()
        return cid

    def delete_curve(self, cid):
        self.data["curves"].pop(cid, None)
        for p in self.data["profiles"].values():
            if p["fan"] == cid:
                p["fan"] = None
        self.save()

    def set_default(self, pid):
        self.data["default_profile"] = self._require_profile(pid)
        self.save()

    def set_game(self, appid, name, pid):
        appid = clean_appid(appid)
        if pid is None:
            self.data["games"].pop(appid, None)
        else:
            self.data["games"][appid] = {"name": str(name)[:100], "profile": self._require_profile(pid)}
        self.save()

    def set_levels(self, appid, name, levels):
        """Brightness and volume for one game. None forgets them."""
        appid = clean_appid(appid)
        if levels is None:
            self.data["levels"].pop(appid, None)
        else:
            self.data["levels"][appid] = clean_levels(name, levels)
        self.save()

    def set_automation(self, changes):
        auto = self.data["automation"]
        for key, value in changes.items():
            if key in ("ac_profile", "dock_profile", "low_profile"):
                auto[key] = None if value is None else self._require_profile(value)
            elif key == "low_percent":
                auto[key] = _ranged(value, 5, 50, "Battery level")
            elif key in ("hold", "notify", "sleep_warn"):
                auto[key] = bool(value)
        self.save()

    def resolve(self, appid, on_ac, percent, docked=False):
        """(profile id, reason). Low battery wins, then the game, the dock, the charger, the default."""
        d, auto = self.data, self.data["automation"]
        if not d["enabled"]:
            return STEAM, "paused"
        if auto["low_profile"] and not on_ac and percent is not None and percent <= auto["low_percent"]:
            return auto["low_profile"], "low_battery"
        if appid and appid in d["games"]:
            return d["games"][appid]["profile"], "game"
        if auto["dock_profile"] and docked:
            return auto["dock_profile"], "docked"
        if auto["ac_profile"] and on_ac:
            return auto["ac_profile"], "charger"
        return d["default_profile"], "default"
