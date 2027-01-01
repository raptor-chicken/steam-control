import { api, type State, type Telemetry } from "../api";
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

const problems = (state: State) => [
  state.warning,
  state.errors.length ? `Not applied: ${state.errors.join(", ")}` : "",
  state.fan.error,
].filter(Boolean);

export function Home({ state }: TabProps) {
  const t = useTelemetry();
  const { config, game } = state;
  const own = game ? config.games[game.appid] : undefined;
  const chosen = own ? own.profile : config.default_profile;
  const choose = (pid: string) => update(own && game ? api.setGameProfile(game.appid, game.name, pid) : api.setDefaultProfile(pid));
  const hottest = Math.max(t?.temps.gpu ?? 0, t?.temps.cpu ?? 0) || null;
  // Automation can run a different profile than the one picked here, so name it.
  const reason = state.active !== chosen ? `Now ${config.profiles[state.active]?.name}: ${reasonText[state.reason].toLowerCase()}` : reasonText[state.reason];
  const now = t?.auto ? `${reason}, ${num(t.tdp, " W")} now` : reason;
  return (
    <>
      {problems(state).map((text) => <Warning key={text}>{text}</Warning>)}
      <Label title={own ? "Profile for this game" : "Profile"}>{now}</Label>
      <Choices cols={Object.keys(config.profiles).length > 6 ? 3 : 2} value={chosen} disabled={!config.enabled} onPick={choose}
        options={Object.entries(config.profiles).map(([data, p]) => ({ data, label: p.name }))} />
      {game && (
        <Switch label="Only for this game" hint={game.name} on={!!own} disabled={!config.enabled}
          onChange={(on) => update(api.setGameProfile(game.appid, game.name, on ? state.active : null))} />
      )}
      {state.playtime && <Label title="Playtime target">{hours((t?.playtime ?? state.playtime).minutes_left / 60)} to go</Label>}
      <Stats cols={3} items={[
        ["Chip", num(hottest, "°C")], batteryTime(t), usage(t),
        ["Fan RPM", num(t?.fan_rpm, "")], ["GPU", num(t?.gpu_percent, "%")], ["CPU", num(t?.cpu_percent, "%")],
      ]} />
    </>
  );
}
