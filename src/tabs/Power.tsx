import { SliderField } from "@decky/ui";
import { useState } from "react";
import { api, type Automation, type Profile, type State } from "../api";
import type { TabProps } from "../index";
import { update, useDebounced, useTelemetry } from "../store";
import { askName, Buttons, Cell, type Choice, choiceLabel, Choices, confirm, Detail, Grid, Label, LEAVE, Note, Pick, Switch, triState } from "../ui";

const EPP: Record<string, string> = {
  performance: "Performance", balance_performance: "Favour speed", balance_power: "Favour battery", power: "Save battery",
};
const nice = (id: string) => EPP[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, " ");
const OWN: Choice[] = [{ data: false, label: LEAVE }, { data: true, label: "Set my own" }];

const MODE_HELP: Record<string, string> = {
  steam: "The limit in Steam's Performance menu applies.",
  fixed: "Lower runs cooler and longer. 2D games are often fine at 5 W, demanding ones need 12 W or more.",
  auto: "Gives each game only the power it needs. Set a frame limit in Steam too: without one, a game takes all it can get.",
};

function AutoNow() {
  const t = useTelemetry();
  return <Label title="Right now">{t?.auto ? `${t.tdp} W` : "Starts with a game"}</Label>;
}

function Editor({ id, state, view, open, top }: {
  id: string; state: State; view: string | null; open: (view: string | null) => void; top: React.ReactNode;
}) {
  const { caps, config } = state;
  const [p, setDraft] = useDebounced<Profile>(config.profiles[id], (next) => update(api.saveProfile(id, next)));
  const set = (changes: Partial<Profile>) => setDraft({ ...p, ...changes });
  const back = () => open(null);

  const lists: Record<string, { key: keyof Profile; title: string; hint?: string; options: Choice[] }> = {
    boost: { key: "boost", title: "CPU boost", hint: "Off saves power in games that lean on the GPU.", options: triState },
    smt: { key: "smt", title: "CPU threads (SMT)", hint: "Off helps a few emulators. Most games want it on.", options: triState },
    epp: { key: "epp", title: "CPU energy", hint: p.governor === "performance" ? "Not used while the governor is Performance." : undefined, options: [{ data: null, label: LEAVE }, ...caps.epps.map((e) => ({ data: e, label: nice(e) }))] },
    governor: { key: "governor", title: "CPU governor", hint: "For advanced users. Steam's choice is right for most games.", options: [{ data: null, label: LEAVE }, ...caps.governors.map((g) => ({ data: g, label: nice(g) }))] },
    fan: { key: "fan", title: "Fan curve", options: [{ data: null, label: "SteamOS controls it" }, ...Object.entries(config.curves).map(([data, c]) => ({ data, label: c.name }))] },
  };
  const list = view ? lists[view] : undefined;
  if (list) return <Pick title={list.title} hint={list.hint} options={list.options} value={p[list.key]} onPick={(v) => set({ [list.key]: v })} onBack={back} />;

  if (view === "tdp" && caps.tdp) {
    const mode = p.auto ? "auto" : p.tdp === null ? "steam" : "fixed";
    const modes = [{ data: "steam", label: "Steam" }, { data: "fixed", label: "Fixed" }, ...(caps.auto || p.auto ? [{ data: "auto", label: "Auto" }] : [])];
    const pickMode = (next: string) => set({
      auto: next === "auto", tdp: next === "steam" ? null : next === "fixed" ? p.tdp ?? 10 : mode === "steam" ? caps.tdp![1] : p.tdp,
    });
    return (
      <Detail title="Power limit" onBack={back}>
        <Choices cols={3} options={modes} value={mode} onPick={pickMode} />
        {p.tdp !== null && <SliderField label={p.auto ? "At most" : "Limit"} value={p.tdp} min={caps.tdp[0]} max={caps.tdp[1]} step={1} showValue valueSuffix=" W" bottomSeparator="none" onChange={(tdp) => set({ tdp })} />}
        {mode === "auto" && state.active === id && <AutoNow />}
        <Note>{MODE_HELP[mode]}</Note>
      </Detail>
    );
  }
  if (view === "gpu" && caps.gpu) {
    const [low, high] = caps.gpu;
    return (
      <Detail title="GPU clock" onBack={back}>
        <Choices cols={2} options={OWN} value={p.gpu_max !== null} onPick={(on) => set(on ? { gpu_min: p.gpu_min ?? low, gpu_max: p.gpu_max ?? high } : { gpu_min: null, gpu_max: null })} />
        {p.gpu_max !== null && (
          <>
            <SliderField label="Lowest" value={p.gpu_min!} min={low} max={high} step={50} showValue valueSuffix=" MHz" bottomSeparator="none" onChange={(v) => set({ gpu_min: v, gpu_max: Math.max(v, p.gpu_max!) })} />
            <SliderField label="Highest" value={p.gpu_max} min={low} max={high} step={50} showValue valueSuffix=" MHz" bottomSeparator="none" onChange={(v) => set({ gpu_max: v, gpu_min: Math.min(v, p.gpu_min!) })} />
          </>
        )}
      </Detail>
    );
  }
  if (view === "cpu" && caps.cpu_mhz) {
    return (
      <Detail title="CPU speed cap" onBack={back}>
        <Choices cols={2} options={OWN} value={p.cpu_max !== null} onPick={(on) => set({ cpu_max: on ? p.cpu_max ?? 2400 : null })} />
        {p.cpu_max !== null && <SliderField label="Fastest" value={p.cpu_max} min={Math.max(800, caps.cpu_mhz[0])} max={Math.max(3500, caps.cpu_mhz[1])} step={100} showValue valueSuffix=" MHz" bottomSeparator="none" onChange={(cpu_max) => set({ cpu_max })} />}
      </Detail>
    );
  }
  const pick = (key: string) => <Cell key={key} label={lists[key].title} value={choiceLabel(lists[key].options, p[lists[key].key])} onClick={() => open(key)} />;
  return (
    <>
      {top}
      <Grid>
        {caps.tdp && <Cell label="Power limit" value={p.auto ? `Auto, up to ${p.tdp} W` : num(p.tdp, "W")} onClick={() => open("tdp")} />}
        {caps.gpu && <Cell label="GPU clock" value={p.gpu_max === null ? LEAVE : `${p.gpu_min}–${p.gpu_max}`} onClick={() => open("gpu")} />}
        {caps.cpu_mhz && <Cell label="CPU speed cap" value={num(p.cpu_max, "MHz")} onClick={() => open("cpu")} />}
        {caps.boost && pick("boost")}
        {caps.smt && pick("smt")}
        {caps.epps.length > 0 && pick("epp")}
        {caps.governors.length > 1 && pick("governor")}
        {caps.fan && pick("fan")}
      </Grid>
    </>
  );
}
const num = (value: number | null, unit: string) => (value === null ? LEAVE : `${value} ${unit}`);

const TITLES = { ac_profile: "When plugged in", dock_profile: "On a TV or monitor", low_profile: "When the battery is low" };
const HINTS = {
  ac_profile: "A game's own profile and the TV or monitor profile go first.",
  dock_profile: "A game's own profile still goes first.",
  low_profile: "Goes before every other profile, until you plug in.",
};

function Automatic({ state, back }: { state: State; back: () => void }) {
  const auto = state.config.automation;
  const [view, open] = useState<"ac_profile" | "dock_profile" | "low_profile" | "percent" | null>(null);
  const set = (changes: Partial<Automation>) => update(api.setAutomation(changes));
  const options = [{ data: null, label: "Don't switch" }, ...Object.entries(state.config.profiles).map(([data, p]) => ({ data, label: p.name }))];
  if (view === "percent") {
    return <Pick title="Battery is low at" cols={2} options={[10, 15, 20, 25, 30, 35, 40, 50].map((p) => ({ data: p, label: `${p}%` }))} value={auto.low_percent}
      onPick={(low_percent) => set({ low_percent })} onBack={() => open(null)} />;
  }
  if (view) {
    return <Pick title={TITLES[view]} cols={2} options={options} value={auto[view]} hint={HINTS[view]} onPick={(v) => set({ [view]: v })} onBack={() => open(null)} />;
  }
  return (
    <Detail title="Automatic switching" onBack={back}>
      <Grid>
        <Cell label="When plugged in" value={choiceLabel(options, auto.ac_profile)} onClick={() => open("ac_profile")} />
        {state.caps.dock && <Cell label="On a TV or monitor" value={choiceLabel(options, auto.dock_profile)} onClick={() => open("dock_profile")} />}
        <Cell label="When battery is low" value={choiceLabel(options, auto.low_profile)} onClick={() => open("low_profile")} />
        {auto.low_profile && <Cell label="Battery is low at" value={`${auto.low_percent}%`} onClick={() => open("percent")} />}
      </Grid>
      <Switch label="Hold my settings" hint="Undo changes Steam makes to them" on={auto.hold} onChange={(hold) => set({ hold })} />
      <Switch label="Tell me when it switches" on={auto.notify} onChange={(notify) => set({ notify })} />
    </Detail>
  );
}

export function Power({ state }: TabProps) {
  const { config } = state;
  const [picked, pick] = useState(state.active);
  const [view, open] = useState<string | null>(null);
  const back = () => open(null);
  const id = config.profiles[picked] ? picked : "steam";
  const profile = config.profiles[id];

  const create = () => askName("New profile", id === "steam" ? "My profile" : `${profile.name} copy`, (name) => {
    update(api.saveProfile(null, { ...profile, name }).then((next) => {
      pick(Object.keys(next.config.profiles).find((k) => !config.profiles[k]) ?? id);
      back();
      return next;
    }));
  });

  if (view === "auto") return <Automatic state={state} back={back} />;
  if (view === "profile") {
    return (
      <Detail title="Choose a profile to edit" onBack={back}>
        <Choices cols={2} value={id} onPick={(v) => { pick(v); back(); }} options={Object.entries(config.profiles).map(([data, p]) => ({ data, label: p.name }))} />
        <Note>This doesn't switch profiles. Do that on the Home tab.</Note>
        <Buttons items={[
          { label: "New", onClick: create },
          { label: "Rename", disabled: id === "steam", onClick: () => askName("Rename profile", profile.name, (name) => update(api.saveProfile(id, { ...profile, name }))) },
          { label: "Delete", disabled: id === "steam", onClick: () => confirm(`Delete ${profile.name}?`, "Games using it go back to the default profile.", "Delete", () => update(api.deleteProfile(id)), true) },
        ]} />
      </Detail>
    );
  }
  const top = (
    <Grid>
      <Cell label={id === state.active ? "Editing, in use now" : "Editing"} value={profile.name} onClick={() => open("profile")} />
      <Cell label="Automatic switching" value={config.automation.ac_profile || config.automation.dock_profile || config.automation.low_profile ? "On" : "Off"} onClick={() => open("auto")} />
    </Grid>
  );
  if (id === "steam") {
    return (
      <>
        {top}
        <Note>Steam default changes nothing, so the settings in Steam's Performance menu apply. Edit another profile, or make your own.</Note>
        <Buttons items={[{ label: "Edit another", onClick: () => open("profile") }, { label: "New profile", onClick: create }]} />
      </>
    );
  }
  return <Editor key={id} id={id} state={state} view={view} open={open} top={top} />;
}
