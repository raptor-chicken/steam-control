"""A pretend Steam Deck: a folder of sysfs files that react like the real driver."""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "py_modules"))
from deck_command.hw import Hw  # noqa: E402

AMD, EC, ACPI, NVME = (f"sys/class/hwmon/hwmon{i}" for i in (4, 5, 0, 1))
CPU = "sys/devices/system/cpu"
BAT = "sys/class/power_supply/BAT1"


class FakeDeck(Hw):
    def __init__(self, root, board="Jupiter", epp=True):
        super().__init__(root)
        self.led_dir = "sys/class/leds/white"  # Windows forbids ':' in file names
        self.sclk, self.pending, self.log = [200, 1600], [200, 1600], []
        files = {
            "sys/class/dmi/id/board_name": board,
            "sys/class/dmi/id/bios_version": "F7A0131" if board == "Jupiter" else "F7G0110",
            "etc/os-release": 'NAME="SteamOS"\nVERSION_ID="3.8"',
            f"{AMD}/name": "amdgpu", f"{AMD}/temp1_input": 60000, f"{AMD}/freq1_input": 800000000,
            f"{AMD}/power1_cap": 15000000, f"{AMD}/power2_cap": 15000000, f"{AMD}/power1_average": 9000000,
            f"{AMD}/device/power_dpm_force_performance_level": "auto",
            f"{AMD}/device/pp_od_clk_voltage": "", f"{AMD}/device/gpu_busy_percent": 71,
            f"{AMD}/device/mem_info_vram_used": 2**29, f"{AMD}/device/mem_info_vram_total": 2**30,
            f"{EC}/name": "steamdeck_hwmon", f"{EC}/fan1_input": 3000, f"{EC}/fan1_target": 0,
            f"{EC}/max_battery_charge_level": 100,
            f"{ACPI}/name": "acpitz", f"{ACPI}/temp1_input": 58000,
            f"{NVME}/name": "nvme", f"{NVME}/temp1_input": 40000,
            f"{CPU}/smt/control": "on", f"{CPU}/cpufreq/boost": 1,
            f"{BAT}/type": "Battery", f"{BAT}/status": "Discharging", f"{BAT}/capacity": 80,
            f"{BAT}/voltage_now": 7700000, f"{BAT}/voltage_min_design": 7700000, f"{BAT}/current_now": 1500000,
            f"{BAT}/charge_now": 4000000, f"{BAT}/charge_full": 5000000, f"{BAT}/charge_full_design": 5200000,
            f"{BAT}/cycle_count": 120,
            "sys/class/power_supply/ACAD/type": "Mains", "sys/class/power_supply/ACAD/online": 0,
            "sys/class/leds/white/brightness": 100, "sys/class/leds/white/max_brightness": 100,
            "proc/meminfo": "MemTotal: 15000000 kB\nMemAvailable: 9000000 kB",
            "proc/stat": "cpu 100 0 100 800 0 0 0 0",
        }
        for i in range(8):
            policy = f"{CPU}/cpufreq/policy{i}"
            files.update({
                f"{policy}/cpuinfo_min_freq": 400000, f"{policy}/cpuinfo_max_freq": 3500000,
                f"{policy}/scaling_max_freq": 3500000, f"{policy}/scaling_cur_freq": 2100000,
                f"{policy}/scaling_governor": "powersave",
                f"{policy}/scaling_available_governors": "performance powersave"})
            if epp:
                files.update({f"{policy}/energy_performance_preference": "balance_performance",
                              f"{policy}/energy_performance_available_preferences":
                                  "default performance balance_performance balance_power power"})
        for rel, value in files.items():
            self.put(rel, value)
        self._show_sclk()

    def put(self, rel, value):
        p = self.path(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(str(value))

    def _show_sclk(self):
        self.put(f"{AMD}/device/pp_od_clk_voltage",
                 f"OD_SCLK:\n0:        {self.sclk[0]}Mhz\n1:       {self.sclk[1]}Mhz\nCCLK_RANGE in Core0:\n"
                 "0:       1400Mhz\n1:       3500Mhz\nOD_RANGE:\nSCLK:     200Mhz       1600Mhz")

    def write(self, rel, value):
        if rel is None:
            return super().write(rel, value)
        self.log.append((rel.split("/")[-1], str(value).strip()))
        if not rel.endswith("pp_od_clk_voltage"):
            return super().write(rel, value)
        # The real driver only accepts clock commands in manual mode, and applies them on "c".
        if self.get_gpu_level() != "manual":
            raise OSError(22, "Invalid argument")
        command = value.strip()
        if m := re.fullmatch(r"s ([01]) (\d+)", command):
            self.pending[int(m[1])] = int(m[2])
        elif command == "c":
            if self.pending[0] > self.pending[1]:
                raise OSError(22, "Invalid argument")
            self.sclk = list(self.pending)
            self._show_sclk()
        else:
            raise OSError(22, "Invalid argument")

    def stats(self):
        """Everything a profile can change, for before/after comparison."""
        return (self.get_tdp_raw(), self.get_gpu_level(), self.get_gpu_range(), self.get_boost(), self.get_smt(),
                self.get_governor(), self.get_epp(), self.read(f"{CPU}/cpufreq/policy3/scaling_max_freq"))


class FakeSystemd:
    """Tracks which units run, with optional failures."""
    def __init__(self):
        self.active, self.fail, self.calls = {"jupiter-fan-control.service"}, set(), []

    async def __call__(self, *args, **_):
        self.calls.append(args)
        if args[0] == "systemd-run":
            if "systemd-run" in self.fail:
                return 1, "no"
            self.active.add("deck-command-fan-guard.service")
            return 0, ""
        verb, unit = args[1], args[-1]
        if verb == "is-active":
            return (0 if unit in self.active else 3), ""
        if verb == "start":
            self.active.add(unit)
        if verb == "stop":
            self.active.discard(unit)
        return 0, ""


class FakeClock:
    def __init__(self):
        self.t, self.suspended = 1000.0, 0.0

    def wall(self):
        return 1.8e9 + self.t + self.suspended

    def awake(self):
        return self.t

    def boot(self):
        return self.t + self.suspended
