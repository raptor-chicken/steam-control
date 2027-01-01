import { PanelSection, PanelSectionRow, SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Points, type State } from "../api";
import { update, useDebounced, useTelemetry } from "../store";
import { askName, Buttons, confirm, FanGraph, Note, num, Select, Tile, Warning } from "../ui";

function Editor({ id, state }: { id: string; state: State }) {
  const t = useTelemetry();
  const curve = state.config.curves[id];
  const [points, setPoints] = useDebounced<Points>(curve.points, (next) => update(api.saveCurve(id, curve.name, next)), 600);
  // Same rules as the backend: never below the safe floor, never falling as it gets hotter.
  const edit = (index: number, rpm: number) => {
    const next = points.map((p) => [...p]) as Points;
    next[index][1] = Math.max(rpm, state.floors[next[index][0]] ?? 0);
    for (let i = index - 1; i >= 0; i--) next[i][1] = Math.min(next[i][1], next[i + 1][1]);
    for (let i = 0; i < next.length; i++) {
      next[i][1] = Math.max(next[i][1], state.floors[next[i][0]] ?? 0, i ? next[i - 1][1] : 0);
    }
    setPoints(next);
  };
  const temp = Math.max(t?.temps.gpu ?? 0, t?.temps.cpu ?? 0) || null;
  return (
    <>
      <PanelSectionRow><FanGraph points={points} temp={temp} rpm={t?.fan_rpm ?? null} onEdit={edit} /></PanelSectionRow>
      <PanelSectionRow>
        <div className="dc-grid">
          <Tile label="Chip temperature" value={num(temp, "°C")} />
          <Tile label={t?.fan_target ? `Fan, aiming for ${t.fan_target <= 10 ? "off" : t.fan_target}` : "Fan, run by SteamOS"} value={num(t?.fan_rpm, " RPM")} />
        </div>
      </PanelSectionRow>
      <Note>Drag the points on the screen or use the sliders. Yellow shows the fan right now.</Note>
      {points.map(([degrees, rpm], i) => (state.floors[degrees] ?? 0) < 7300 && (
        <PanelSectionRow key={degrees}>
          <SliderField label={`At ${degrees}°C`} value={rpm} min={state.floors[degrees] ?? 0} max={7300} step={100} showValue valueSuffix=" RPM" bottomSeparator="none" onChange={(v) => edit(i, v)} />
        </PanelSectionRow>
      ))}
      <Note>Safety limits: speeds at 75°C and above have a minimum, 90°C always runs at full speed, and a hot SSD can raise the fan too.</Note>
    </>
  );
}

export function Fan({ state }: { state: State }) {
  const { config, caps } = state;
  const active = config.profiles[state.active];
  const ids = Object.keys(config.curves);
  const [picked, pick] = useState(active?.fan ?? ids[0]);
  const id = config.curves[picked] ? picked : ids[0];
  if (!caps.fan) return <PanelSection title="Fan"><Warning>{caps.fan_reason}</Warning></PanelSection>;

  const curve = id ? config.curves[id] : undefined;
  const create = () => askName("New fan curve", curve ? `${curve.name} copy` : "My curve", (name) =>
    update(api.saveCurve(null, name, curve?.points ?? [[45, 1500], [55, 2000], [65, 3000], [70, 3600], [75, 4300], [80, 5200], [85, 6300], [90, 7300]])
      .then((next) => {
        pick(Object.keys(next.config.curves).find((k) => !config.curves[k]) ?? id);
        return next;
      })));
  return (
    <>
      <PanelSection title="In use now">
        {state.fan.error && <Warning>{state.fan.error}</Warning>}
        {state.active === "steam"
          ? <Note>SteamOS controls the fan. To use a curve, choose another profile on the Home tab, then pick its curve here.</Note>
          : <Select label={`Fan for ${active.name}`} value={active.fan} onChange={(fan) => { if (fan) pick(fan); update(api.saveProfile(state.active, { ...active, fan })); }}
              options={[{ data: null, label: "SteamOS controls the fan" }, ...ids.map((data) => ({ data, label: config.curves[data].name }))]} />}
      </PanelSection>
      <PanelSection title="Edit a curve">
        {curve && <Select label="Curve" value={id} options={ids.map((data) => ({ data, label: config.curves[data].name }))} onChange={pick} />}
        <Buttons items={[
          { label: "New", onClick: create },
          { label: "Rename", disabled: !curve, onClick: () => askName("Rename curve", curve!.name, (name) => update(api.saveCurve(id, name, curve!.points))) },
          { label: "Delete", disabled: !curve, onClick: () => confirm(`Delete ${curve!.name}?`, "Profiles using it let SteamOS control the fan again.", "Delete", () => update(api.deleteCurve(id)), true) },
        ]} />
        {curve && <Editor key={id} id={id} state={state} />}
      </PanelSection>
    </>
  );
}
