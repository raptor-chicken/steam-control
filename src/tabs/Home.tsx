import { useEffect, useRef, useState } from "react";
import { api, type State, type Telemetry } from "../api";
import { summary } from "../profiles";
import { update, useTelemetry } from "../store";
import { Choices, hours, Label, num, reasonText, Stats, Switch, Warning } from "../ui";
import type { TabProps } from "../index";

export function batteryTime(t: Telemetry | null): [label: string, value: string] {
  const b = t?.battery;
  if (!b) return ["Battery", "–"];
  const left = b.status === "Discharging" && b.watts > 0.5 ? b.wh_now / b.watts : null;
  return left === null ? [t!.on_ac ? "Plugged in" : "Battery", num(b.percent, "%")] : [`Left at ${num(b.percent, "%")}`, hours(left)];
}
export const usage = (t: Telemetry | null): [string, string] =>
  [t?.battery?.status === "Charging" ? "Charging" : "Power use", num(t?.battery?.watts, " W", 1)];

const SETTING: Record<string, string> = { tdp: "power limit", gpu: "GPU clock", cpu_max: "CPU speed cap", boost: "CPU boost", smt: "CPU threads", epp: "CPU energy", governor: "CPU governor" };
const problems = (state: State) => [
  state.warning,
  state.errors.length ? `Not applied: ${state.errors.map((e) => e.replace(/^\w+/, (key) => SETTING[key] ?? key)).join(", ")}` : "",
  state.fan.error,
].filter(Boolean);

export function Home({ state }: TabProps) {
  const t = useTelemetry();
  const { config, game, builtin } = state;
  const ids = Object.keys(config.profiles);
  const [looking, setLooking] = useState<string | null>(null); // the profile button that has focus
  // Moving between buttons sends "left" and then "entered". Wait a moment, so the text never jumps back in between.
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const look = (pid: string | null) => {
    clearTimeout(leaving.current);
    if (pid) setLooking(pid); else leaving.current = setTimeout(() => setLooking(null), 120);
  };
  useEffect(() => () => clearTimeout(leaving.current), []);
  // A press counts at once. The Deck needs a moment to apply it, and showing the old choice until then looks like a glitch.
  const [pressed, setPressed] = useState<string | null>(null);
  const presses = useRef(0);
  const own = game ? config.games[game.appid] : undefined;
  const waiting = pressed && config.profiles[pressed] ? pressed : null;
  const chosen = waiting ?? (own ? own.profile : config.default_profile);
  const choose = async (pid: string) => {
    const press = ++presses.current;
    setPressed(pid);
    await update(own && game ? api.setGameProfile(game.appid, game.name, pid) : api.setDefaultProfile(pid));
    if (press === presses.current) setPressed(null); // a newer press is still on its way otherwise
  };
  const shown = looking && config.profiles[looking] ? looking : chosen;
  const playtime = state.playtime && (t?.playtime ?? state.playtime);
  const hottest = Math.max(t?.temps.gpu ?? 0, t?.temps.cpu ?? 0) || null;
  // Automation can run a different profile than the one picked here, so name it.
  const reason = waiting ? reasonText[own ? "game" : "default"] : state.active !== chosen ? `Now ${config.profiles[state.active]?.name}: ${reasonText[state.reason].toLowerCase()}` : reasonText[state.reason];
  const now = t?.auto && !waiting && t.active === state.active ? `${reason}, ${num(t.tdp, " W")} now` : reason;
  return (
    <>
      {problems(state).map((text) => <Warning key={text}>{text}</Warning>)}
      <Label title={config.profiles[shown].name}>{shown === chosen ? now : "Press to use"}</Label>
      <div className="dc-line-note">{builtin.about[shown] ?? summary(config.profiles[shown], config.curves)}</div>
      <Choices cols={ids.length > 6 ? 3 : 2} value={chosen} disabled={!config.enabled} onLook={look} onPick={(pid) => { look(pid); void choose(pid); }}
        options={ids.map((data) => ({ data, label: config.profiles[data].name }))} />
      {game && (
        <Switch slim label={`Only for ${game.name}`} on={!!own} disabled={!config.enabled}
          onChange={(on) => update(api.setGameProfile(game.appid, game.name, on ? state.active : null))} />
      )}
      <Stats cols={3} items={[
        ["Chip", num(hottest, "°C")], playtime ? ["Target to go", hours(playtime.minutes_left / 60)] : batteryTime(t), usage(t),
        ["Fan RPM", num(t?.fan_rpm, "")], ["GPU", num(t?.gpu_percent, "%")], ["CPU", num(t?.cpu_percent, "%")],
      ]} />
    </>
  );
}
