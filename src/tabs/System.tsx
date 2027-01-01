import { Field, PanelSection, PanelSectionRow, SliderField, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import { api, attempt, installUpdate, type State, type StorageOverview, type SystemInfo } from "../api";
import { power } from "../steam";
import { setState, update, useDebounced } from "../store";
import { Buttons, bytes, confirm, Note } from "../ui";

function Updates({ state }: { state: State }) {
  const { update: u, config } = state;
  const [busy, setBusy] = useState<"" | "check" | "install">("");
  const act = async (kind: "check" | "install", work: () => Promise<unknown>) => {
    setBusy(kind);
    await attempt(work());
    setBusy("");
  };
  if (!u.repo) {
    return <Note>Version {u.current}. This copy can't update itself. Install the zip from your GitHub releases page once to turn updates on.</Note>;
  }
  return (
    <>
      <Note>
        {u.version ? `Version ${u.version} is ready. You have ${u.current}.` : `Version ${u.current}.${u.checked ? " You're up to date." : ""}`}
      </Note>
      {u.version && u.notes && <Note><span style={{ whiteSpace: "pre-wrap" }}>{u.notes}</span></Note>}
      <Buttons items={[
        ...(u.version ? [{ label: busy === "install" ? "Downloading…" : "Update", disabled: !!busy, onClick: () => void act("install", installUpdate) }] : []),
        { label: busy === "check" ? "Checking…" : "Check for updates", disabled: !!busy, onClick: () => void act("check", () => api.checkUpdate().then(setState)) },
      ]} />
      <PanelSectionRow>
        <ToggleField label="Check every day" description="Asks GitHub for the newest version. You confirm before anything installs." checked={config.updates.auto}
          onChange={(on) => update(api.setAutoUpdate(on))} />
      </PanelSectionRow>
    </>
  );
}

export function System({ state }: { state: State }) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [storage, setStorage] = useState<StorageOverview | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [led, setLed] = useDebounced(state.led ?? 100, (v) => update(api.setLed(v)));
  const refresh = (work: Promise<SystemInfo>) => attempt(work).then((next) => next && setInfo(next));
  useEffect(() => {
    refresh(api.systemInfo());
    attempt(api.storageOverview()).then((next) => next && setStorage(next));
  }, []);
  const clean = async () => {
    setCleaning(true);
    const next = await attempt(api.cleanLeftovers());
    if (next) setStorage(next);
    setCleaning(false);
  };
  return (
    <>
      <PanelSection title="Power menu">
        <Buttons items={[
          { label: "Sleep", onClick: () => void power.sleep() },
          { label: "Restart", onClick: () => confirm("Restart the Deck?", "Unsaved game progress is lost.", "Restart", power.restart) },
          { label: "Shut down", onClick: () => confirm("Shut down the Deck?", "Unsaved game progress is lost.", "Shut down", power.shutdown) },
        ]} />
        <Buttons items={[
          { label: "Restart Steam", onClick: () => confirm("Restart Steam?", "Any running game closes. This fixes most menu glitches.", "Restart Steam", power.restartSteam) },
          { label: "Desktop mode", onClick: () => confirm("Switch to desktop mode?", "Any running game closes.", "Switch", power.desktop) },
        ]} />
      </PanelSection>
      <PanelSection title="Device">
        {state.caps.led && (
          <PanelSectionRow>
            <SliderField label="Power light" value={led} min={0} max={100} step={5} showValue valueSuffix="%" onChange={setLed} />
          </PanelSectionRow>
        )}
        {info?.wifi_powersave != null && (
          <PanelSectionRow>
            <ToggleField label="Wi-Fi power saving" description="Turn off for smoother streaming and online play" checked={info.wifi_powersave}
              onChange={(on) => refresh(api.setWifiPowersave(on))} />
          </PanelSectionRow>
        )}
        {info && (
          <PanelSectionRow>
            <ToggleField label="Remote access (SSH)" description="Lets computers on your network log in. Set a password in desktop mode first." checked={info.ssh}
              onChange={(on) => on
                ? confirm("Turn on remote access?", "Anyone on your network who knows your Deck's password can log in. It stays on after a restart.", "Turn on", () => void refresh(api.setSsh(true)))
                : void refresh(api.setSsh(false))} />
          </PanelSectionRow>
        )}
      </PanelSection>
      <PanelSection title="Storage">
        {!storage && <Note>Measuring…</Note>}
        {storage?.disks.map((d) => (
          <PanelSectionRow key={d.name + d.total}><Field label={d.name} description={`of ${bytes(d.total)}`} focusable>{bytes(d.free)} free</Field></PanelSectionRow>
        ))}
        {storage && (storage.leftover_count > 0
          ? (
            <>
              <Note>{storage.leftover_count} uninstalled {storage.leftover_count === 1 ? "game" : "games"} left shader files behind ({bytes(storage.leftover_bytes)}).</Note>
              <Buttons items={[{ label: cleaning ? "Cleaning…" : "Clean up", disabled: cleaning, onClick: clean }]} />
            </>
          )
          : <Note>No shader files left behind by uninstalled games.</Note>)}
      </PanelSection>
      <PanelSection title="Updates"><Updates state={state} /></PanelSection>
      <PanelSection title="Deck Command">
        <PanelSectionRow>
          <ToggleField label="Turned on" description="Off gives every setting back to Steam" checked={state.config.enabled} onChange={(on) => update(api.setEnabled(on))} />
        </PanelSectionRow>
        <Buttons items={[{
          label: "Reset everything",
          onClick: () => confirm("Reset Deck Command?", "Deletes your profiles, fan curves, game choices and power use history. Your games are not touched.", "Reset", () => update(api.resetSettings()), true),
        }]} />
        {info && <Note>{info.model}, {info.os}<br />Kernel {info.kernel ?? "unknown"}<br />BIOS {info.bios ?? "unknown"}</Note>}
      </PanelSection>
    </>
  );
}
