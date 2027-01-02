import { SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Playtime, type Sleep, type State } from "../api";
import type { TabProps } from "../index";
import { judge, type Verdict } from "../profiles";
import { update, useDebounced, useTelemetry } from "../store";
import { Buttons, Cell, Detail, Grid, hours, Note, num, Pages, Stats, Switch, Warning } from "../ui";
import { batteryTime, usage } from "./Home";

const STATUS: Record<Playtime["status"], string> = {
  starting: "Measuring your game's power use.",
  on_track: "On track.",
  adjusting: "Lowering the power limit to reach your target.",
  out_of_reach: "Too long for this charge, even at the lowest limit. Lower the brightness or frame rate.",
  charging: "Paused while plugged in.",
};

const VERDICT: Record<Verdict, string> = {
  short: "Too short to judge.",
  normal: "That's normal.",
  raised: "A little high, but nothing to worry about.",
  high: "That's high.",
};
const drain = (s: Sleep) => `${num(s.used, "%", s.used < 10 ? 1 : 0)} in ${hours(s.minutes / 60)}`;
const when = (s: Sleep) => new Date(s.end * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
const perHour = (used: number, minutes: number) => num(used / (minutes / 60), "%", 1);

function SleepReport({ state, all, showAll, back }: { state: State; all: boolean; showAll: (all: boolean) => void; back: () => void }) {
  const sleeps = [...state.config.sleeps].reverse();
  const last = sleeps[0];
  const warn = (
    <Switch label="Warn me when it's high" on={state.config.automation.sleep_warn} onChange={(sleep_warn) => update(api.setAutomation({ sleep_warn }))} />
  );
  if (!last) {
    return <Detail title="Sleep report" onBack={back}><Note>Let the Deck sleep on battery for 20 minutes or more, and what it used shows up here.</Note>{warn}</Detail>;
  }
  if (all) {
    return (
      <Detail title="Recent sleeps" onBack={() => showAll(false)}>
        <Pages per={4}>{sleeps.map((s) => <Stats key={s.end} cols={1} items={[[s.game ? `${when(s)}, ${s.game} was open` : when(s), drain(s)]]} />)}</Pages>
      </Detail>
    );
  }
  const verdict = judge(last.used, last.minutes);
  const total = sleeps.reduce((sum, s) => ({ used: sum.used + s.used, minutes: sum.minutes + s.minutes }), { used: 0, minutes: 0 });
  const advice = last.game ? `${last.game} was open. Close games before sleep to save battery.` : "If it keeps happening, restart the Deck.";
  return (
    <Detail title="Sleep report" onBack={back}>
      <Stats items={[["Used last sleep", num(last.used, "%", 1)], ["Asleep", hours(last.minutes / 60)], ["Per hour", perHour(last.used, last.minutes)], ["Usual per hour", perHour(total.used, total.minutes)]]} />
      {verdict === "high" ? <Warning>{VERDICT.high} {advice}</Warning> : <Note>{VERDICT[verdict]}</Note>}
      <Grid cols={1}><Cell label="Recent sleeps" value={`${sleeps.length} measured`} onClick={() => showAll(true)} /></Grid>
      {warn}
    </Detail>
  );
}

export function Battery({ state }: TabProps) {
  const t = useTelemetry();
  const b = t?.battery;
  const [view, open] = useState<"limit" | "playtime" | "games" | "sleep" | "sleeps" | null>(null);
  const [target, setTarget] = useState(3);
  const [limit, setLimit] = useDebounced(state.charge_limit ?? 100, (v) => update(api.setChargeLimit(v)));
  // The state knows at once that it started or stopped; readings follow a moment later.
  const playtime = state.playtime && (t?.playtime ?? state.playtime);
  const insights = Object.entries(state.config.insights).sort(([, a], [, z]) => z.minutes - a.minutes).slice(0, 6);
  const back = () => open(null);

  if (view === "sleep" || view === "sleeps") return <SleepReport key={view} state={state} all={view === "sleeps"} showAll={(all) => open(all ? "sleeps" : "sleep")} back={back} />;
  if (view === "limit") {
    return (
      <Detail title="Charge limit" onBack={back}>
        <SliderField label="Stop charging at" value={limit} min={50} max={100} step={5} showValue valueSuffix="%" bottomSeparator="none" onChange={setLimit} />
        <Note>80% slows battery wear if you mostly play plugged in. Steam has its own charge limit too, so change it in one place only.</Note>
      </Detail>
    );
  }
  if (view === "playtime") {
    return (
      <Detail title="Playtime target" onBack={back}>
        {playtime ? (
          <>
            <Stats items={[
              ["Time to go", hours(playtime.minutes_left / 60)], ["Power limit now", playtime.tdp ? `${playtime.tdp} W` : "None"],
              ["Using", num(playtime.draw, " W", 1)], ["Can use", num(playtime.budget, " W", 1)],
            ]} />
            {playtime.status === "out_of_reach" ? <Warning>{STATUS.out_of_reach}</Warning> : <Note>{STATUS[playtime.status]}</Note>}
            <Buttons items={[{ label: "Stop", onClick: () => update(api.stopPlaytime()) }]} />
          </>
        ) : (
          <>
            <Note>Choose how long the battery should last. The power limit adjusts itself to get you there.</Note>
            <SliderField label="Make it last" value={target} min={0.5} max={12} step={0.5} showValue valueSuffix=" h" bottomSeparator="none" onChange={setTarget} />
            <Buttons items={[{ label: t?.on_ac ? "Unplug to start" : "Start", disabled: !state.config.enabled || t?.on_ac, onClick: () => update(api.startPlaytime(target)) }]} />
          </>
        )}
      </Detail>
    );
  }
  if (view === "games") {
    return (
      <Detail title="Power use by game" onBack={back}>
        {insights.length === 0
          ? <Note>Play on battery for a few minutes and each game's real power use shows up here.</Note>
          : <Stats cols={1} items={insights.map(([, g]) => [`${g.watts.toFixed(1)} W${b && g.watts ? `, ${hours(b.wh_full / g.watts)} on a full charge` : ""}`, g.name])} />}
      </Detail>
    );
  }
  const last = state.config.sleeps[state.config.sleeps.length - 1];
  return (
    <>
      <Stats items={[batteryTime(t), usage(t), ["Battery health", num(b?.health, "%")], ["Charge cycles", b?.cycles ? String(b.cycles) : "–"]]} />
      <Grid>
        {state.caps.tdp && <Cell label="Playtime target" value={playtime ? `${hours(playtime.minutes_left / 60)} to go` : "Off"} onClick={() => open("playtime")} />}
        {state.caps.charge_limit && <Cell label="Stop charging at" value={`${limit}%`} onClick={() => open("limit")} />}
      </Grid>
      <Grid cols={1}>
        <Cell label="Last sleep" value={last ? `Used ${drain(last)}` : "Nothing measured yet"} onClick={() => open("sleep")} />
        <Cell label="Power use by game" value={insights.length ? `${insights[0][1].name}, ${insights[0][1].watts.toFixed(1)} W` : "Nothing measured yet"} onClick={() => open("games")} />
      </Grid>
    </>
  );
}
