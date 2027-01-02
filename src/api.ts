import { callable, toaster } from "@decky/api";
import type { Levels } from "./levels";

export interface Profile {
  name: string;
  tdp: number | null;
  gpu_min: number | null;
  gpu_max: number | null;
  boost: boolean | null;
  smt: boolean | null;
  cpu_max: number | null;
  governor: string | null;
  epp: string | null;
  fan: string | null;
  /** Find the lowest limit the game is happy with. tdp is then the most it may use. */
  auto: boolean;
  /** Stop Wi-Fi from napping between packets while this profile runs. */
  wifi_awake: boolean;
}
export type Points = [temp: number, rpm: number][];
export interface Curve { name: string; points: Points }
export interface Automation {
  ac_profile: string | null;
  dock_profile: string | null;
  low_profile: string | null;
  low_percent: number;
  hold: boolean;
  notify: boolean;
  sleep_warn: boolean;
}
export interface Game { appid: string; name: string }
export interface Insight { name: string; watts: number; minutes: number; temp: number }
/** One sleep on battery: when it ended (seconds), how long it took and the percent it used. */
export interface Sleep { end: number; minutes: number; used: number; game: string }
/** missing: this Deck has no such control. changed: something else, such as Steam, changed it. */
export type Check = "ok" | "missing" | "failed" | "changed";
export type Reason = "default" | "game" | "docked" | "charger" | "low_battery" | "paused";
export interface Playtime {
  hours: number;
  minutes_left: number;
  tdp: number | null;
  status: "starting" | "on_track" | "adjusting" | "out_of_reach" | "charging";
  draw: number | null;
  budget: number | null;
}
export interface State {
  config: {
    enabled: boolean;
    default_profile: string;
    profiles: Record<string, Profile>;
    curves: Record<string, Curve>;
    automation: Automation;
    games: Record<string, { name: string; profile: string }>;
    levels: Record<string, Levels & { name: string }>;
    insights: Record<string, Insight>;
    /** Measured power use per profile, in games on battery. */
    profile_use: Record<string, { watts: number; minutes: number }>;
    sleeps: Sleep[];
    updates: { auto: boolean };
  };
  caps: {
    tdp: [number, number] | null;
    gpu: [number, number] | null;
    auto: boolean;
    dock: boolean;
    cpu_mhz: [number, number] | null;
    smt: boolean;
    boost: boolean;
    governors: string[];
    epps: string[];
    fan: boolean;
    fan_reason: string;
    charge_limit: boolean;
    led: boolean;
  };
  builtin: { about: Record<string, string>; missing: string[]; changed: string[] };
  floors: Record<string, number>;
  active: string;
  reason: Reason;
  game: Game | null;
  errors: string[];
  warning: string;
  fan: { active: boolean; target: number | null; error: string };
  playtime: Playtime | null;
  update: { repo: string | null; current: string; checked: boolean; version: string | null; notes: string | null };
  charge_limit: number | null;
  led: number | null;
}
export interface Battery {
  percent: number | null;
  status: string | null;
  watts: number;
  wh_now: number;
  wh_full: number;
  wh_design: number;
  health: number | null;
  cycles: number | null;
}
export interface Telemetry {
  temps: { gpu: number | null; cpu: number | null; ssd: number | null };
  fan_rpm: number | null;
  fan_target: number | null;
  apu_watts: number | null;
  cpu_percent: number | null;
  cpu_mhz: number | null;
  gpu_percent: number | null;
  gpu_mhz: number | null;
  ram_gb: [number, number] | null;
  vram_gb: [number, number] | null;
  battery: Battery | null;
  on_ac: boolean;
  tdp: number | null;
  /** When the newest sleep in the report ended. */
  last_sleep: number | null;
  playtime: Playtime | null;
  active: string;
  reason: Reason;
  /** Auto power is steering the limit right now. */
  auto: boolean;
}
export interface GameStorage { shader: number; prefix: number; backup: number; has_prefix: boolean; has_backup: boolean }
export interface StorageOverview {
  disks: { name: string; total: number; free: number }[];
  leftover_count: number;
  leftover_bytes: number;
}
export interface SystemInfo {
  model: string;
  bios: string | null;
  os: string;
  kernel: string | null;
  wifi_powersave: boolean | null;
  /** The profile in use keeps Wi-Fi awake, so the switch has no say now. */
  wifi_held: boolean;
  ssh: boolean;
  version: string;
}

export interface PreparedUpdate { artifact: string; name: string; version: string; hash: string }

export const api = {
  getState: callable<[], State>("get_state"),
  getTelemetry: callable<[], Telemetry>("get_telemetry"),
  setEnabled: callable<[boolean], State>("set_enabled"),
  setRunningGame: callable<[string | null, string], State>("set_running_game"),
  setDefaultProfile: callable<[string], State>("set_default_profile"),
  setGameProfile: callable<[string, string, string | null], State>("set_game_profile"),
  setGameLevels: callable<[string, string, Levels | null], State>("set_game_levels"),
  saveProfile: callable<[string | null, Profile], State>("save_profile"),
  deleteProfile: callable<[string], State>("delete_profile"),
  /** Reads the settings of the profile in use back from the hardware. */
  checkProfile: callable<[], { active: string; checks: Record<string, Check> }>("check_profile"),
  /** One built-in profile as it came, or with null every built-in one that was deleted. */
  resetProfile: callable<[string | null], State>("reset_profile"),
  saveCurve: callable<[string | null, string, Points], State>("save_curve"),
  deleteCurve: callable<[string], State>("delete_curve"),
  setAutomation: callable<[Partial<Automation>], State>("set_automation"),
  resetSettings: callable<[], State>("reset_settings"),
  setChargeLimit: callable<[number], State>("set_charge_limit"),
  startPlaytime: callable<[number], State>("start_playtime"),
  stopPlaytime: callable<[], State>("stop_playtime"),
  setLed: callable<[number], State>("set_led"),
  listGames: callable<[], Game[]>("list_games"),
  gameStorage: callable<[string], GameStorage>("game_storage"),
  clearShaders: callable<[string], GameStorage>("clear_shaders"),
  resetPrefix: callable<[string], GameStorage>("reset_prefix"),
  restorePrefix: callable<[string], GameStorage>("restore_prefix"),
  deletePrefixBackup: callable<[string], GameStorage>("delete_prefix_backup"),
  storageOverview: callable<[], StorageOverview>("storage_overview"),
  cleanLeftovers: callable<[], StorageOverview>("clean_leftovers"),
  systemInfo: callable<[], SystemInfo>("system_info"),
  setWifiPowersave: callable<[boolean], SystemInfo>("set_wifi_powersave"),
  checkUpdate: callable<[], State>("check_update"),
  prepareUpdate: callable<[], PreparedUpdate>("prepare_update"),
  setAutoUpdate: callable<[boolean], State>("set_auto_update"),
  fix: callable<["sound" | "wifi" | "bluetooth"], string>("fix"),
  setSsh: callable<[boolean], SystemInfo>("set_ssh"),
};

/** Download and verify the update, then open Decky's own install prompt. */
export async function installUpdate() {
  const update = await api.prepareUpdate();
  const decky = (window as any).DeckyBackend;
  if (!decky?.call) throw new Error("This Decky version can't install it. Get the zip from the GitHub releases page");
  const UPDATE = 2; // Decky's InstallType.UPDATE
  await decky.call("utilities/install_plugin", update.artifact, update.name, update.version, update.hash, UPDATE);
}

/** Run a backend call. A failure becomes a toast and returns null. */
export async function attempt<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (e) {
    toaster.toast({ title: "Deck Command", body: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
