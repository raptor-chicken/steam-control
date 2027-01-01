import { PanelSection, PanelSectionRow, SliderField, ToggleField } from "@decky/ui";
import { useState } from "react";
import { api, type Automation, type Profile, type State } from "../api";
import { update, useDebounced } from "../store";
import { askName, Buttons, confirm, LEAVE, Note, OptionalSlider, Select, triState } from "../ui";

const EPP: Record<string, string> = {
  performance: "Performance", balance_performance: "Balanced, favour speed", balance_power: "Balanced, favour battery", power: "Battery saving",
};
const label = (id: string) => EPP[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, " ");

function Editor({ id, state }: { id: string; state: State }) {
  const { caps, config } = state;
  const [p, setDraft] = useDebounced<Profile>(config.profiles[id], (next) => update(api.saveProfile(id, next)));
  const set = (changes: Partial<Profile>) => setDraft({ ...p, ...changes });
  const gpuOn = p.gpu_max !== null;
  return (
    <>
      {caps.tdp && <OptionalSlider label="Power limit" value={p.tdp} start={10} min={caps.tdp[0]} max={caps.tdp[1]} step={1} suffix=" W" onChange={(tdp) => set({ tdp })} />}
      {caps.gpu && (
        <>
          <PanelSectionRow>
            <ToggleField label="GPU clock range" description={gpuOn ? undefined : LEAVE} checked={gpuOn} bottomSeparator={gpuOn ? "none" : "standard"}
              onChange={(on) => set(on ? { gpu_min: caps.gpu![0], gpu_max: caps.gpu![1] } : { gpu_min: null, gpu_max: null })} />
          </PanelSectionRow>
          {gpuOn && (
            <>
              <PanelSectionRow>
                <SliderField label="Lowest" value={p.gpu_min!} min={caps.gpu[0]} max={caps.gpu[1]} step={50} showValue valueSuffix=" MHz" bottomSeparator="none"
                  onChange={(v) => set({ gpu_min: v, gpu_max: Math.max(v, p.gpu_max!) })} />
              </PanelSectionRow>
              <PanelSectionRow>
                <SliderField label="Highest" value={p.gpu_max!} min={caps.gpu[0]} max={caps.gpu[1]} step={50} showValue valueSuffix=" MHz"
                  onChange={(v) => set({ gpu_max: v, gpu_min: Math.min(v, p.gpu_min!) })} />
              </PanelSectionRow>
            </>
          )}
        </>
      )}
      {caps.cpu_mhz && <OptionalSlider label="CPU speed cap" value={p.cpu_max} start={2400} min={Math.max(800, caps.cpu_mhz[0])} max={Math.max(3500, caps.cpu_mhz[1])} step={100} suffix=" MHz" onChange={(cpu_max) => set({ cpu_max })} />}
      {caps.boost && <Select label="CPU boost" description="Off saves power in GPU-heavy games" value={p.boost} options={triState} onChange={(boost) => set({ boost })} />}
      {caps.smt && <Select label="CPU threads (SMT)" description="Off can help some emulators" value={p.smt} options={triState} onChange={(smt) => set({ smt })} />}
      {caps.epps.length > 0 && (
        <Select label="CPU energy preference" value={p.epp} onChange={(epp) => set({ epp })}
          options={[{ data: null, label: LEAVE }, ...caps.epps.map((e) => ({ data: e, label: label(e) }))]} />
      )}
      {caps.governors.length > 1 && (
        <Select label="CPU governor" value={p.governor} onChange={(governor) => set({ governor })}
          description={p.governor === "performance" && caps.epps.length ? "Replaces the energy preference" : undefined}
          options={[{ data: null, label: LEAVE }, ...caps.governors.map((g) => ({ data: g, label: label(g) }))]} />
      )}
      {caps.fan && (
        <Select label="Fan curve" value={p.fan} onChange={(fan) => set({ fan })}
          options={[{ data: null, label: "SteamOS controls the fan" }, ...Object.entries(config.curves).map(([data, c]) => ({ data, label: c.name }))]} />
      )}
    </>
  );
}

export function Power({ state }: { state: State }) {
  const { config } = state;
  const [picked, pick] = useState(state.active);
  const id = config.profiles[picked] ? picked : "steam";
  const profile = config.profiles[id];
  const auto = config.automation;
  const setAuto = (changes: Partial<Automation>) => update(api.setAutomation(changes));
  const [percent, setPercent] = useDebounced(auto.low_percent, (low_percent) => setAuto({ low_percent }));
  const profiles = Object.entries(config.profiles).map(([data, p]) => ({ data, label: p.name }));
  const orNothing = [{ data: null, label: "Don't switch" }, ...profiles];

  const create = () => askName("New profile", profile.name === "Steam default" ? "My profile" : `${profile.name} copy`, async (name) => {
    const before = new Set(Object.keys(config.profiles));
    await update(api.saveProfile(null, { ...profile, name }).then((next) => {
      pick(Object.keys(next.config.profiles).find((k) => !before.has(k)) ?? id);
      return next;
    }));
  });

  return (
    <>
      <PanelSection title="Edit a profile">
        <Select label="Profile" description={id === state.active ? "In use now" : undefined} value={id} options={profiles} onChange={pick} />
        <Buttons items={[
          { label: "New", onClick: create },
          { label: "Rename", disabled: id === "steam", onClick: () => askName("Rename profile", profile.name, (name) => update(api.saveProfile(id, { ...profile, name }))) },
          { label: "Delete", disabled: id === "steam", onClick: () => confirm(`Delete ${profile.name}?`, "Games using it go back to the default profile.", "Delete", () => update(api.deleteProfile(id)), true) },
        ]} />
        {id === "steam"
          ? <Note>Steam default changes nothing. Your settings in Steam's Performance menu apply. Press New to build your own profile.</Note>
          : <Editor key={id} id={id} state={state} />}
      </PanelSection>
      <PanelSection title="Switch automatically">
        <Select label="When plugged in" description="A game's own profile goes first" value={auto.ac_profile} options={orNothing} onChange={(ac_profile) => setAuto({ ac_profile })} />
        <Select label="When the battery is low" value={auto.low_profile} options={orNothing} onChange={(low_profile) => setAuto({ low_profile })} />
        {auto.low_profile && (
          <PanelSectionRow>
            <SliderField label="Low means" value={percent} min={5} max={50} step={5} showValue valueSuffix="%" onChange={setPercent} />
          </PanelSectionRow>
        )}
        <PanelSectionRow>
          <ToggleField label="Hold my settings" description="If Steam changes a value this profile sets, change it back within 5 seconds" checked={auto.hold} onChange={(hold) => setAuto({ hold })} />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField label="Tell me when profiles switch" checked={auto.notify} onChange={(notify) => setAuto({ notify })} />
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
