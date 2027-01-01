import { SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Points, type State } from "../api";
import type { TabProps } from "../index";
import { update, useDebounced, useTelemetry } from "../store";
import { askName, Buttons, Cell, Choices, confirm, Detail, FanGraph, Grid, Label, Note, num, Pick, Warning } from "../ui";

const START: Points = [[45, 1500], [55, 2000], [65, 3000], [70, 3600], [75, 4300], [80, 5200], [85, 6300], [90, 7300]];

function Editor({ id, state }: { id: string; state: State }) {
  const t = useTelemetry();
  const curve = state.config.curves[id];
  const [selected, select] = useState(2);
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
  const [degrees, rpm] = points[selected];
  return (
    <>
      <Label title="Right now">{num(temp, "°C")}, {num(t?.fan_rpm, " RPM")}</Label>
      <FanGraph points={points} temp={temp} rpm={t?.fan_rpm ?? null} selected={selected} onSelect={select} onEdit={edit} />
      <Choices small cols={7} value={selected} onPick={select} options={points.slice(0, -1).map(([t], i) => ({ data: i, label: `${t}°` }))} />
      <SliderField label={`Speed at ${degrees}°C`} value={rpm} min={state.floors[degrees] ?? 0} max={7300} step={100} showValue valueSuffix=" RPM"
        bottomSeparator="none" onChange={(v) => edit(selected, v)} />
    </>
  );
}

export function Fan({ state, go }: TabProps) {
  const { config, caps } = state;
  const active = config.profiles[state.active];
  const ids = Object.keys(config.curves);
  const [picked, pick] = useState(active?.fan ?? ids[0]);
  const [view, open] = useState<"use" | "curve" | null>(null);
  const back = () => open(null);
  const id = config.curves[picked] ? picked : ids[0];
  if (!caps.fan) return <Warning>{caps.fan_reason}</Warning>;

  const curve = id ? config.curves[id] : undefined;
  const curves = ids.map((data) => ({ data, label: config.curves[data].name }));
  const create = () => askName("New fan curve", curve ? `${curve.name} copy` : "My curve", (name) =>
    update(api.saveCurve(null, name, curve?.points ?? START).then((next) => {
      pick(Object.keys(next.config.curves).find((k) => !config.curves[k]) ?? id);
      back();
      return next;
    })));

  if (view === "use" && state.active === "steam") {
    return (
      <Detail title="Use a fan curve" onBack={back}>
        <Note>Steam default leaves the fan to SteamOS. Pick another profile on the Home tab first, then choose its curve here.</Note>
        <Buttons items={[{ label: "Go to Home", onClick: () => go("home") }]} />
      </Detail>
    );
  }
  if (view === "use") {
    return <Pick title={`Fan for ${active.name}`} options={[{ data: null, label: "SteamOS controls it" }, ...curves]} value={active.fan} onBack={back}
      onPick={(fan) => { if (fan) pick(fan); update(api.saveProfile(state.active, { ...active, fan })); }} />;
  }
  if (view === "curve") {
    return (
      <Detail title="Choose a curve to edit" onBack={back}>
        <Choices cols={2} options={curves} value={id} onPick={(v) => { pick(v); back(); }} />
        <Buttons items={[
          { label: "New", onClick: create },
          { label: "Rename", disabled: !curve, onClick: () => askName("Rename curve", curve!.name, (name) => update(api.saveCurve(id, name, curve!.points))) },
          { label: "Delete", disabled: !curve, onClick: () => confirm(`Delete ${curve!.name}?`, "Profiles using it let SteamOS control the fan again.", "Delete", () => update(api.deleteCurve(id)), true) },
        ]} />
        <Note>To stay safe, speeds from 75°C up have a minimum, 90°C always runs at full speed, and a hot SSD can raise the fan too.</Note>
      </Detail>
    );
  }
  return (
    <>
      {state.fan.error && <Warning>{state.fan.error}</Warning>}
      <Grid>
        <Cell label={`Fan for ${active.name}`} value={active.fan ? config.curves[active.fan].name : "SteamOS"} onClick={() => open("use")} />
        <Cell label="Editing curve" value={curve?.name ?? "None"} onClick={() => open("curve")} />
      </Grid>
      {curve && <Editor key={id} id={id} state={state} />}
    </>
  );
}
