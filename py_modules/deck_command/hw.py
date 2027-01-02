"""All Steam Deck hardware access lives here.

Every path goes through `Hw.path`, so the tests can point the whole class at a
fake directory tree. Anything a given Deck, BIOS or kernel does not offer reads
as None and is reported as unsupported instead of failing.
"""
import os
import re
from pathlib import Path

# Valve's own limits (steamos-manager, data/devices/steam-deck.toml).
TDP_MIN, TDP_MAX = 3, 15
GPU_MIN, GPU_MAX = 200, 1600

CPU = "sys/devices/system/cpu"


class Hw:
    def __init__(self, root="/"):
        self.root = Path(root)
        self._hwmon = {}
        self._cpu_last = None
        self._core_last = {}
        self.led_dir = "sys/class/leds/status:white"

    # ---- raw access -------------------------------------------------------
    def path(self, rel):
        return self.root / str(rel).lstrip("/")

    def read(self, rel):
        try:
            return self.path(rel).read_text().strip()
        except (OSError, UnicodeDecodeError):
            return None

    def read_int(self, rel):
        try:
            return int(self.read(rel))
        except (TypeError, ValueError):
            return None

    def write(self, rel, value):
        if rel is None:
            raise OSError("control not found")
        # No O_CREAT: a missing sysfs attribute must fail, not become a file.
        fd = os.open(self.path(rel), os.O_WRONLY | os.O_TRUNC)
        try:
            os.write(fd, str(value).encode())
        finally:
            os.close(fd)

    def exists(self, rel):
        return self.path(rel).exists()

    def hwmon(self, name):
        cached = self._hwmon.get(name)
        if cached and self.read(f"{cached}/name") == name:
            return cached
        base = self.path("sys/class/hwmon")
        if base.is_dir():
            for d in sorted(base.iterdir()):
                rel = f"sys/class/hwmon/{d.name}"
                if self.read(f"{rel}/name") == name:
                    self._hwmon[name] = rel
                    return rel
        return None

    def _gpu(self, attr):
        base = self.hwmon("amdgpu")
        return f"{base}/device/{attr}" if base else None

    def _first_int(self, *rels):
        for rel in rels:
            value = self.read_int(rel) if rel else None
            if value is not None:
                return value
        return None

    # ---- identity ---------------------------------------------------------
    def board(self):
        return self.read("sys/class/dmi/id/board_name")

    def model(self):
        return {"Jupiter": "Steam Deck LCD", "Galileo": "Steam Deck OLED"}.get(self.board(), "Unknown device")

    def is_deck(self):
        return self.board() in ("Jupiter", "Galileo")

    def info(self):
        release = dict(re.findall(r'^(\w+)="?([^"\n]*)"?$', self.read("etc/os-release") or "", re.M))
        return {
            "model": self.model(),
            "bios": self.read("sys/class/dmi/id/bios_version"),
            "os": f'{release.get("NAME", "Linux")} {release.get("VERSION_ID", "")}'.strip(),
            "kernel": self.read("proc/sys/kernel/osrelease"),
        }

    # ---- power limit ------------------------------------------------------
    def get_tdp(self):
        base = self.hwmon("amdgpu")
        value = self.read_int(f"{base}/power1_cap") if base else None
        return None if value is None else round(value / 1_000_000)

    def get_tdp_raw(self):
        base = self.hwmon("amdgpu")
        if not base:
            return None
        caps = [self.read_int(f"{base}/power{i}_cap") for i in (1, 2)]
        # Half a reading must never be remembered as the original, or restoring would leave the other half low.
        if any(v is None and self.exists(f"{base}/power{i}_cap") for i, v in enumerate(caps, 1)):
            raise OSError("the power limit is unreadable")
        return None if caps == [None, None] else caps

    def set_tdp(self, watts):
        watts = max(TDP_MIN, min(TDP_MAX, int(watts)))
        self.set_tdp_raw([watts * 1_000_000] * 2)

    def set_tdp_raw(self, caps):
        base = self.hwmon("amdgpu")
        if not base:
            raise OSError("amdgpu sensor not found")
        for i, value in enumerate(caps, 1):
            if value is not None and self.exists(f"{base}/power{i}_cap"):
                self.write(f"{base}/power{i}_cap", value)

    # ---- GPU clock --------------------------------------------------------
    def get_gpu_level(self):
        rel = self._gpu("power_dpm_force_performance_level")
        return self.read(rel) if rel else None

    def get_gpu_range(self):
        """Current [min, max] MHz from the overdrive table, or None."""
        rel = self._gpu("pp_od_clk_voltage")
        text = (self.read(rel) if rel else None) or ""
        section = text.split("OD_SCLK:")[-1] if "OD_SCLK:" in text else ""
        found = re.findall(r"^\s*([01]):\s*(\d+)\s*mhz", section, re.I | re.M)[:2]
        return [int(mhz) for _, mhz in found] if len(found) == 2 else None

    def set_gpu_range(self, low, high):
        low = max(GPU_MIN, min(GPU_MAX, int(low)))
        high = max(low, min(GPU_MAX, int(high)))
        self.write(self._gpu("power_dpm_force_performance_level"), "manual")
        od = self._gpu("pp_od_clk_voltage")
        for command in (f"s 0 {low}", f"s 1 {high}", "c"):
            self.write(od, command + "\n")

    def set_gpu_auto(self, level="auto"):
        # Widen the range first; the driver keeps an old range otherwise.
        self.set_gpu_range(GPU_MIN, GPU_MAX)
        self.write(self._gpu("power_dpm_force_performance_level"), level)

    # ---- CPU --------------------------------------------------------------
    def _policies(self):
        base = self.path(f"{CPU}/cpufreq")
        names = [d.name for d in base.glob("policy*")] if base.is_dir() else []
        return [f"{CPU}/cpufreq/{n}" for n in sorted(names, key=lambda n: int(n[6:]))]

    def _write_policies(self, attr, value):
        policies = self._policies()
        if not policies:
            raise OSError("no CPU frequency controls found")
        for policy in policies:
            self.write(f"{policy}/{attr}", value)

    def _policy0(self, attr):
        policies = self._policies()
        return self.read(f"{policies[0]}/{attr}") if policies else None

    def get_smt(self):
        return {"on": True, "off": False}.get(self.read(f"{CPU}/smt/control"))

    def set_smt(self, on):
        self.write(f"{CPU}/smt/control", "on" if on else "off")

    def get_boost(self):
        value = self.read(f"{CPU}/cpufreq/boost")
        # Some kernels only have a switch per core.
        return {"1": True, "0": False}.get(self._policy0("boost") if value is None else value)

    def set_boost(self, on):
        value = "1" if on else "0"
        if self.exists(f"{CPU}/cpufreq/boost"):
            self.write(f"{CPU}/cpufreq/boost", value)
        else:
            self._write_policies("boost", value)

    def get_cpu_limits(self):
        low, high = self._policy0("cpuinfo_min_freq"), self._policy0("cpuinfo_max_freq")
        return [int(low) // 1000, int(high) // 1000] if low and high else None

    def set_cpu_max(self, mhz):
        """Cap every core. None removes the cap."""
        for policy in self._policies():
            high = self.read_int(f"{policy}/cpuinfo_max_freq")
            low = self.read_int(f"{policy}/cpuinfo_min_freq")
            if high and low:
                self.write(f"{policy}/scaling_max_freq", high if mhz is None else max(low, min(high, int(mhz) * 1000)))

    def get_cpu_max(self):
        """The cap in MHz, also when it is as high as the CPU can go."""
        cap = self._policy0("scaling_max_freq")
        return int(cap) // 1000 if cap else None

    def governors(self):
        return (self._policy0("scaling_available_governors") or "").split()

    def get_governor(self):
        return self._policy0("scaling_governor")

    def set_governor(self, name):
        self._write_policies("scaling_governor", name)

    def epps(self):
        # "default" only restores the firmware value, so it is not a useful choice.
        available = (self._policy0("energy_performance_available_preferences") or "").split()
        return [e for e in available if e != "default"]

    def get_epp(self):
        return self._policy0("energy_performance_preference")

    def set_epp(self, name):
        self._write_policies("energy_performance_preference", name)

    # ---- battery ----------------------------------------------------------
    def _supplies(self):
        base = self.path("sys/class/power_supply")
        return [f"sys/class/power_supply/{d.name}" for d in sorted(base.iterdir())] if base.is_dir() else []

    def battery(self):
        bat = next((s for s in self._supplies()
                    if self.read(f"{s}/type") == "Battery" and self.read(f"{s}/scope") != "Device"), None)
        if not bat:
            return None
        get = lambda attr: self.read_int(f"{bat}/{attr}")
        volts = (get("voltage_now") or 0) / 1e6
        status = self.read(f"{bat}/status")
        if get("charge_full") is not None:
            # charge_* is in uAh. Use the nominal voltage so Wh does not sag under load.
            nominal = (get("voltage_min_design") or get("voltage_now") or 0) / 1e6
            now, full, design = ((get(f"charge_{k}") or 0) / 1e6 * nominal for k in ("now", "full", "full_design"))
        else:
            now, full, design = ((get(f"energy_{k}") or 0) / 1e6 for k in ("now", "full", "full_design"))
        current, power = get("current_now"), get("power_now")
        watts = abs(power) / 1e6 if power is not None else abs(current or 0) / 1e6 * volts
        return {
            "percent": get("capacity"),
            "status": status,
            "watts": round(watts, 2),
            "wh_now": round(now, 2),
            "wh_full": round(full, 2),
            "wh_design": round(design, 2),
            # Healthy batteries often hold a little more than their rated size.
            "health": min(100, round(100 * full / design)) if design else None,
            "cycles": get("cycle_count"),
        }

    def on_ac(self):
        online = [self.read_int(f"{s}/online") for s in self._supplies()
                  if self.read(f"{s}/type") in ("Mains", "USB")]
        return any(v == 1 for v in online)

    def _charge_path(self):
        base = self.hwmon("steamdeck_hwmon")
        rel = f"{base}/max_battery_charge_level" if base else None
        return rel if rel and self.exists(rel) else None

    def get_charge_limit(self):
        rel = self._charge_path()
        value = self.read_int(rel) if rel else None
        return 100 if value == 0 else value

    def set_charge_limit(self, percent):
        rel = self._charge_path()
        if not rel:
            raise OSError("this BIOS or kernel has no charge limit control")
        self.write(rel, max(50, min(100, int(percent))))

    # ---- fan --------------------------------------------------------------
    def fan_dir(self):
        return self.hwmon("steamdeck_hwmon") or self.hwmon("jupiter")

    def fan_support(self):
        """(supported, reason). Mirrors the BIOS check in Valve's fan service."""
        base = self.fan_dir()
        if not self.is_deck():
            return False, "Fan control only works on Steam Deck hardware."
        if not base or not self.exists(f"{base}/fan1_target"):
            return False, "This system does not expose the Deck's fan."
        bios = self.read("sys/class/dmi/id/bios_version") or ""
        minimum = {"F7A": 106, "F7G": 7}.get(bios[:3])
        digits = bios[3:7]
        if minimum is None or not digits.isdigit() or int(digits) < minimum:
            return False, "Update the Deck's BIOS to use custom fan curves."
        return True, ""

    def fan_rpm(self):
        base = self.fan_dir()
        return self.read_int(f"{base}/fan1_input") if base else None

    def set_fan_target(self, rpm):
        self.write(f"{self.fan_dir()}/fan1_target", int(rpm))

    def temps(self):
        def celsius(rel):
            value = self.read_int(rel) if rel else None
            # 255 C and above is a sensor overflow (see Valve's fan service).
            return None if value is None or not 0 < value < 255_000 else value / 1000
        out = {}
        for key, name in (("gpu", "amdgpu"), ("cpu", "acpitz"), ("ssd", "nvme")):
            base = self.hwmon(name)
            out[key] = celsius(f"{base}/temp1_input") if base else None
        return out

    # ---- docking ----------------------------------------------------------
    def _outputs(self):
        """External display connectors, such as card0-DP-1. The Deck's own panel is eDP."""
        base = self.path("sys/class/drm")
        names = [d.name for d in base.glob("card*-*")] if base.is_dir() else []
        return [n for n in sorted(names) if n.split("-")[1] in ("DP", "HDMI", "DVI", "VGA")]

    def docked(self):
        return any(self.read(f"sys/class/drm/{n}/status") == "connected" for n in self._outputs())

    # ---- power LED --------------------------------------------------------
    def get_led(self):
        value, top = self.read_int(f"{self.led_dir}/brightness"), self.read_int(f"{self.led_dir}/max_brightness")
        return round(100 * value / top) if value is not None and top else None

    def set_led(self, percent):
        top = self.read_int(f"{self.led_dir}/max_brightness")
        if not top:
            raise OSError("LED control is not available")
        self.write(f"{self.led_dir}/brightness", round(max(0, min(100, int(percent))) * top / 100))

    # ---- telemetry --------------------------------------------------------
    def _cpu_percent(self):
        line = (self.read("proc/stat") or "").split("\n")[0].split()[1:]
        if len(line) < 5:
            return None
        ticks = [int(v) for v in line[:8]]
        idle, total = ticks[3] + ticks[4], sum(ticks)
        last, self._cpu_last = self._cpu_last, (idle, total)
        if not last or total <= last[1]:
            return None
        return round(100 * (1 - (idle - last[0]) / (total - last[1])))

    def gpu_percent(self):
        rel = self._gpu("gpu_busy_percent")
        return self.read_int(rel) if rel else None

    def load(self):
        """How close the game is to being held back: the GPU or the busiest CPU thread, in percent."""
        gpu, busiest, seen = self.gpu_percent(), 0, {}
        if gpu is None:
            return None
        for line in (self.read("proc/stat") or "").split("\n"):
            name, *ticks = line.split() or [""]
            if re.fullmatch(r"cpu\d+", name) and len(ticks) >= 5:
                ticks = [int(v) for v in ticks[:8]]
                idle, total = seen[name] = ticks[3] + ticks[4], sum(ticks)
                last = self._core_last.get(name)
                if last and total > last[1]:
                    busiest = max(busiest, 100 * (1 - (idle - last[0]) / (total - last[1])))
        self._core_last = seen
        return max(0, min(100, max(gpu, busiest)))

    def telemetry(self):
        amd = self.hwmon("amdgpu")
        mem = dict(re.findall(r"^(\w+):\s+(\d+)", self.read("proc/meminfo") or "", re.M))
        total, available = int(mem.get("MemTotal", 0)), int(mem.get("MemAvailable", 0))
        power = self._first_int(f"{amd}/power1_average", f"{amd}/power1_input") if amd else None
        clock = self.read_int(f"{amd}/freq1_input") if amd else None
        cores = [self.read_int(f"{p}/scaling_cur_freq") or 0 for p in self._policies()]
        vram_used, vram_total = (self.read_int(self._gpu(f"mem_info_vram_{k}")) if amd else None for k in ("used", "total"))
        return {
            "temps": self.temps(),
            "fan_rpm": self.fan_rpm(),
            "apu_watts": round(power / 1e6, 1) if power is not None else None,
            "cpu_percent": self._cpu_percent(),
            "cpu_mhz": max(cores) // 1000 if cores else None,
            "gpu_percent": self.gpu_percent(),
            "gpu_mhz": round(clock / 1e6) if clock is not None else None,
            "ram_gb": [round((total - available) / 1048576, 1), round(total / 1048576, 1)] if total else None,
            "vram_gb": [round(vram_used / 2**30, 1), round(vram_total / 2**30, 1)] if vram_used is not None and vram_total else None,
            "battery": self.battery(),
            "on_ac": self.on_ac(),
            "tdp": self.get_tdp(),
        }

    def capabilities(self):
        fan_ok, fan_reason = self.fan_support()
        gpu = self._gpu("pp_od_clk_voltage")
        return {
            "tdp": [TDP_MIN, TDP_MAX] if self.get_tdp() is not None else None,
            "gpu": [GPU_MIN, GPU_MAX] if gpu and self.exists(gpu) else None,
            "auto": self.get_tdp() is not None and self.gpu_percent() is not None,
            "dock": bool(self._outputs()),
            "cpu_mhz": self.get_cpu_limits(),
            "smt": self.get_smt() is not None,
            "boost": self.get_boost() is not None,
            "governors": self.governors(),
            "epps": self.epps(),
            "fan": fan_ok,
            "fan_reason": fan_reason,
            "charge_limit": self._charge_path() is not None,
            "led": self.get_led() is not None,
        }
