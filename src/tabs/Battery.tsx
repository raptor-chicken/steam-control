import { SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Playtime } from "../api";
import type { TabProps } from "../index";
import { update, useDebounced, useTelemetry } from "../store";
import { Buttons, Cell, Detail, Grid, hours, Note, num, Stats, Warning } from "../ui";
import { batteryTime, usage } from "./Home";

const STATUS: Record<Playtime["status"], string> = {
  starting: "Measuring your game's power use.",
  on_track: "On track.",
  adjusting: "Lowering the power limit to reach your target.",
  out_of_reach: "Too long for this charge, even at the lowest limit. Lower the brightness or frame rate.",
  charging: "Paused while plugged in.",
};

export function Battery({ state }: TabProps) {
  const t = useTelemetry();
  const b = t?.battery;
  const [view, open] = useState<"limit" | "playtime" | "games" | null>(null);
  const [target, setTarget] = useState(3);
  const [limit, setLimit] = useDebounced(state.charge_limit ?? 100, (v) => update(api.setChargeLimit(v)));
  // The state knows at once that it started or stopped; readings follow a moment later.
  const playtime = state.playtime && (t?.playtime ?? state.playtime);
  const insights = Object.entries(state.config.insights).sort(([, a], [, z]) => z.minutes - a.minutes).slice(0, 6);
  const back = () => open(null);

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
  return (
    <>
      <Stats items={[batteryTime(t), usage(t), ["Battery health", num(b?.health, "%")], ["Charge cycles", b?.cycles ? String(b.cycles) : "–"]]} />
      <Grid>
        {state.caps.tdp && <Cell label="Playtime target" value={playtime ? `${hours(playtime.minutes_left / 60)} to go` : "Off"} onClick={() => open("playtime")} />}
        {state.caps.charge_limit && <Cell label="Stop charging at" value={`${limit}%`} onClick={() => open("limit")} />}
      </Grid>
      <Grid cols={1}>
        <Cell label="Power use by game" value={insights.length ? `${insights[0][1].name}, ${insights[0][1].watts.toFixed(1)} W` : "Nothing measured yet"} onClick={() => open("games")} />
      </Grid>
    </>
  );
}
