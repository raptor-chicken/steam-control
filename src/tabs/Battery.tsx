import { PanelSection, PanelSectionRow, SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Playtime, type State } from "../api";
import { update, useDebounced, useTelemetry } from "../store";
import { Buttons, hours, Note, num, Tile, Warning } from "../ui";
import { batteryTime } from "./Home";

const STATUS: Record<Playtime["status"], string> = {
  starting: "Measuring your game's power use.",
  on_track: "On track.",
  adjusting: "Lowering the power limit to reach your target.",
  out_of_reach: "Too long for this charge, even at the lowest power limit. Lower the brightness or frame rate to help.",
  charging: "Paused while plugged in.",
};

export function Battery({ state }: { state: State }) {
  const t = useTelemetry();
  const b = t?.battery;
  const [target, setTarget] = useState(3);
  const [limit, setLimit] = useDebounced(state.charge_limit ?? 100, (v) => update(api.setChargeLimit(v)));
  const playtime = t ? t.playtime : state.playtime;
  const time = batteryTime(t);
  const insights = Object.entries(state.config.insights).sort(([, a], [, z]) => z.minutes - a.minutes).slice(0, 8);
  return (
    <>
      <PanelSection title="Battery">
        <PanelSectionRow>
          <div className="dc-grid">
            <Tile label={time.label} value={time.value} />
            <Tile label={b?.status === "Charging" ? "Charging at" : "Whole Deck uses"} value={num(b?.watts, " W", 1)} />
            <Tile label="Battery health" value={num(b?.health, "%")} />
            <Tile label="Charge cycles" value={b?.cycles ? String(b.cycles) : "–"} />
          </div>
        </PanelSectionRow>
        {state.caps.charge_limit && (
          <PanelSectionRow>
            <SliderField label="Stop charging at" value={limit} min={50} max={100} step={5} showValue valueSuffix="%"
              description={limit < 100 ? "Slows battery wear. Steam has its own charge limit, so change it in one place only." : "80% slows battery wear if you mostly play plugged in"}
              onChange={setLimit} />
          </PanelSectionRow>
        )}
      </PanelSection>
      {state.caps.tdp && (
        <PanelSection title="Playtime target">
          {state.playtime && playtime ? (
            <>
              <PanelSectionRow>
                <div className="dc-grid">
                  <Tile label="Time to go" value={hours(playtime.minutes_left / 60)} />
                  <Tile label="Power limit now" value={playtime.tdp ? `${playtime.tdp} W` : "Not limited"} />
                  <Tile label="Using" value={num(playtime.draw, " W", 1)} />
                  <Tile label="Can use" value={num(playtime.budget, " W", 1)} />
                </div>
              </PanelSectionRow>
              {playtime.status === "out_of_reach" ? <Warning>{STATUS.out_of_reach}</Warning> : <Note>{STATUS[playtime.status]}</Note>}
              <Buttons items={[{ label: "Stop", onClick: () => update(api.stopPlaytime()) }]} />
            </>
          ) : (
            <>
              <Note>Need the battery to last a flight? Choose a time and the power limit adjusts itself to get you there.</Note>
              <PanelSectionRow>
                <SliderField label="Make it last" value={target} min={0.5} max={12} step={0.5} showValue valueSuffix=" h" bottomSeparator="none" onChange={setTarget} />
              </PanelSectionRow>
              <Buttons items={[{ label: "Start", disabled: !state.config.enabled || t?.on_ac, onClick: () => update(api.startPlaytime(target)) }]} />
              {t?.on_ac && <Note>Unplug the charger to start.</Note>}
            </>
          )}
        </PanelSection>
      )}
      <PanelSection title="What your games use">
        {insights.length === 0
          ? <Note>Play on battery for a few minutes and each game's real power use shows up here.</Note>
          : (
            <PanelSectionRow>
              <div className="dc-grid" style={{ gridTemplateColumns: "1fr" }}>
                {insights.map(([appid, g]) => (
                  <Tile key={appid} label={`${g.watts.toFixed(1)} W${b && g.watts ? `, about ${hours(b.wh_full / g.watts)} on a full charge` : ""}`} value={g.name} />
                ))}
              </div>
            </PanelSectionRow>
          )}
      </PanelSection>
    </>
  );
}
