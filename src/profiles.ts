// Describes profiles in words.
import type { Battery, Profile, State } from "./api";

export const EPP: Record<string, string> = {
  performance: "Performance", balance_performance: "Favour speed", balance_power: "Favour battery", power: "Save battery",
};

/** What a profile sets, in one line. */
export function summary(p: Profile, curves: State["config"]["curves"] = {}): string {
  const parts = [
    p.auto ? `Auto, up to ${p.tdp} W` : p.tdp !== null && `${p.tdp} W`,
    p.gpu_max !== null && `GPU up to ${p.gpu_max} MHz`,
    p.boost !== null && `boost ${p.boost ? "on" : "off"}`,
    p.smt !== null && `SMT ${p.smt ? "on" : "off"}`,
    p.cpu_max !== null && `CPU up to ${p.cpu_max} MHz`,
    p.wifi_awake && "Wi-Fi kept awake",
    p.fan && curves[p.fan] && `${curves[p.fan].name} fan`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Changes nothing";
}

const EFFORT: Record<string, string> = {
  performance: "Tells the processor to go for speed.", balance_performance: "Tells the processor to lean towards speed.",
  balance_power: "Tells the processor to lean towards saving.", power: "Tells the processor to save battery.",
};
/** What a profile does, one everyday sentence per setting, with the name the hardware check uses. */
export function explain(p: Profile, curves: State["config"]["curves"] = {}, most = 15): [key: string, text: string][] {
  const set: [string, string | false | null][] = [
    ["tdp", p.auto ? `Gives the game only the power it needs, up to ${p.tdp} W.`
      : p.tdp !== null && (p.tdp >= most ? `Allows full power, ${p.tdp} W, even if Steam is set lower.` : `Holds power to ${p.tdp} W. Full power is ${most} W.`)],
    ["gpu", p.gpu_max !== null && `Keeps the graphics chip at ${p.gpu_max} MHz or less.`],
    ["cpu_max", p.cpu_max !== null && `Keeps the processor at ${p.cpu_max} MHz or less.`],
    ["boost", p.boost !== null && (p.boost ? "Keeps the processor's short speed bursts on." : "Stops the processor's short speed bursts.")],
    ["smt", p.smt !== null && (p.smt ? "Keeps all processor threads on." : "Uses half the processor threads.")],
    ["epp", p.epp !== null && (EFFORT[p.epp] ?? `Sets processor energy use to ${p.epp}.`)],
    ["governor", p.governor !== null && `Sets the processor governor to ${p.governor}.`],
    ["wifi", p.wifi_awake && "Keeps Wi-Fi awake, for smoother streaming."],
    ["fan", p.fan !== null && !!curves[p.fan] && `Runs the fan on the ${curves[p.fan].name} curve.`],
  ];
  const lines = set.filter((line): line is [string, string] => !!line[1]);
  return lines.length ? [...lines, ["rest", "Steam decides the rest."]] : [["rest", "Changes nothing, so Steam decides everything."]];
}

/** How long a full charge lasted with this profile, measured in real games. */
export function fullCharge(id: string, state: State, battery: Battery | null | undefined): number | null {
  const use = state.config.profile_use[id];
  return use && use.watts > 0 && battery?.wh_full ? battery.wh_full / use.watts : null;
}

export type Verdict = "short" | "normal" | "raised" | "high";
/** Judges a sleep by percent per hour. There is no official figure: these lines come from what owners report. */
export function judge(used: number, minutes: number): Verdict {
  if (minutes < 30) return "short";
  const rate = used / (minutes / 60);
  return rate <= 1 ? "normal" : rate < 2 ? "raised" : "high";
}
