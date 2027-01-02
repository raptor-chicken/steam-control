import { SliderField } from "@decky/ui";
import { useEffect, useState } from "react";
import { api, attempt, installUpdate, type State, type StorageOverview, type SystemInfo } from "../api";
import type { TabProps } from "../index";
import type { Output } from "../levels";
import { power, setBrightness, setVolume, watchBrightness, watchVolume } from "../steam";
import { setState, update, useDebounced } from "../store";
import { Buttons, bytes, Cell, confirm, Detail, Grid, Note, Stats, Switch } from "../ui";

function Updates({ state, back }: { state: State; back: () => void }) {
  const { update: u, config } = state;
  const [busy, setBusy] = useState<"" | "check" | "install">("");
  const act = async (kind: "check" | "install", work: () => Promise<unknown>) => {
    setBusy(kind);
    await attempt(work());
    setBusy("");
  };
  if (!u.repo) {
    return <Detail title="Updates" onBack={back}><Note>Version {u.current}. This copy can't update itself. Install the zip from the GitHub releases page once to turn updates on.</Note></Detail>;
  }
  return (
    <Detail title="Updates" onBack={back}>
      <Note>{u.version ? `Version ${u.version} is ready. You have ${u.current}.` : `You have version ${u.current}.${u.checked ? " It's the newest." : ""}`}</Note>
      <Buttons cols={1} busy={!!busy} items={[
        ...(u.version ? [{ label: busy === "install" ? "Downloading…" : "Update", onClick: () => void act("install", installUpdate) }] : []),
        { label: busy === "check" ? "Checking…" : "Check for updates", onClick: () => void act("check", () => api.checkUpdate().then(setState)) },
      ]} />
      <Switch label="Check every day" hint="You confirm before anything installs" on={config.updates.auto} onChange={(on) => update(api.setAutoUpdate(on))} />
      {u.version && u.notes && <Note><span style={{ whiteSpace: "pre-wrap" }}>{u.notes}</span></Note>}
    </Detail>
  );
}

const FIXES = [
  { what: "sound", label: "Restart sound", body: "Sound cuts out for a moment. Use this when it is missing or crackling." },
  { what: "wifi", label: "Restart Wi-Fi", body: "Downloads and online games lose their connection for a few seconds." },
  { what: "bluetooth", label: "Restart Bluetooth", body: "Bluetooth controllers and headphones disconnect for a moment." },
] as const;

function Fixes({ back }: { back: () => void }) {
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState("");
  const run = async (what: (typeof FIXES)[number]["what"]) => {
    setBusy(what);
    setResult("");
    const message = await attempt(api.fix(what));
    setResult(message ? `${message}.` : "That didn't work. Restarting the Deck usually does.");
    setBusy("");
  };
  return (
    <Detail title="Fix problems" onBack={back}>
      <Note>Restarts one part of the Deck, for when it stops working after sleep. Your game keeps running.</Note>
      <Buttons cols={1} busy={!!busy} items={FIXES.map(({ what, label, body }) => ({
        label: busy === what ? "Restarting…" : label, onClick: () => confirm(`${label}?`, body, "Restart", () => void run(what)),
      }))} />
      {result && <Note>{result}</Note>}
    </Detail>
  );
}

const slider = { min: 0, max: 100, showValue: true, valueSuffix: "%", bottomSeparator: "none" } as const;

export function System({ state }: TabProps) {
  const [view, open] = useState<string | null>(null);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [storage, setStorage] = useState<StorageOverview | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [brightness, showBrightness] = useState<number | null>(null);
  const [volume, showVolume] = useState<Output | null>(null);
  const [led, setLed] = useDebounced(state.led ?? 100, (v) => update(api.setLed(v)));
  const refresh = (work: Promise<SystemInfo>) => attempt(work).then((next) => next && setInfo(next));
  useEffect(() => {
    refresh(api.systemInfo());
    attempt(api.storageOverview()).then((next) => next && setStorage(next));
    const stop = [watchBrightness(showBrightness), watchVolume(showVolume)];
    return () => stop.forEach((fn) => fn());
  }, []);
  const back = () => open(null);
  const clean = async () => {
    setCleaning(true);
    const next = await attempt(api.cleanLeftovers());
    if (next) setStorage(next);
    setCleaning(false);
  };

  if (view === "updates") return <Updates state={state} back={back} />;
  if (view === "fix") return <Fixes back={back} />;
  if (view === "screen") {
    return (
      <Detail title="Screen, sound and light" onBack={back}>
        {brightness !== null && <SliderField {...slider} label="Brightness" value={Math.round(brightness * 100)} step={1} onChange={(v) => { showBrightness(v / 100); setBrightness(v / 100); }} />}
        {volume && <SliderField {...slider} label="Volume" value={Math.round(volume.value * 100)} step={1} onChange={(v) => { showVolume({ ...volume, value: v / 100 }); setVolume(volume.device, v / 100); }} />}
        {state.caps.led && <SliderField {...slider} label="Power light" value={led} step={5} onChange={setLed} />}
      </Detail>
    );
  }
  if (view === "power") {
    return (
      <Detail title="Power menu" onBack={back}>
        <Buttons cols={1} items={[
          { label: "Sleep", onClick: () => void power.sleep() },
          { label: "Restart Steam", onClick: () => confirm("Restart Steam?", "Any running game closes. This fixes most menu glitches.", "Restart Steam", power.restartSteam) },
          { label: "Desktop mode", onClick: () => confirm("Switch to desktop mode?", "Any running game closes.", "Switch", power.desktop) },
          { label: "Restart", onClick: () => confirm("Restart the Deck?", "Unsaved game progress is lost.", "Restart", power.restart) },
          { label: "Shut down", onClick: () => confirm("Shut down the Deck?", "Unsaved game progress is lost.", "Shut down", power.shutdown) },
        ]} />
      </Detail>
    );
  }
  if (view === "network") {
    return (
      <Detail title="Network" onBack={back}>
        {info?.wifi_powersave != null && <Switch label="Wi-Fi power saving" hint={info.wifi_held ? "Off while the profile in use keeps Wi-Fi awake" : "Turn off for smoother streaming and online play"} disabled={info.wifi_held} on={info.wifi_powersave} onChange={(on) => refresh(api.setWifiPowersave(on))} />}
        {info && <Switch label="Remote access (SSH)" hint="Lets computers on your network log in. Set a password in desktop mode first" on={info.ssh}
          onChange={(on) => on
            ? confirm("Turn on remote access?", "Anyone on your network who knows your Deck's password can log in. It stays on after a restart.", "Turn on", () => void refresh(api.setSsh(true)))
            : void refresh(api.setSsh(false))} />}
      </Detail>
    );
  }
  if (view === "storage" && storage) {
    return (
      <Detail title="Storage" onBack={back}>
        <Stats cols={1} items={storage.disks.map((d) => [`${d.name}, ${bytes(d.total)} in total`, `${bytes(d.free)} free`])} />
        <Note>{storage.leftover_count
          ? `${storage.leftover_count} uninstalled ${storage.leftover_count === 1 ? "game" : "games"} left shader files behind (${bytes(storage.leftover_bytes)}).`
          : "Uninstalled games left no shader files behind."}</Note>
        {storage.leftover_count > 0 && <Buttons busy={cleaning} items={[{ label: cleaning ? "Cleaning…" : "Clean up", onClick: clean }]} />}
      </Detail>
    );
  }
  if (view === "about") {
    return (
      <Detail title="Deck Command" onBack={back}>
        <Switch label="Turned on" hint="Off gives every setting back to Steam" on={state.config.enabled} onChange={(on) => update(api.setEnabled(on))} />
        {info && <Note>{info.model}<br />{info.os}<br />Kernel {info.kernel ?? "unknown"}<br />BIOS {info.bios ?? "unknown"}<br />Deck Command {state.update.current}</Note>}
        <Buttons items={[{
          label: "Reset everything",
          onClick: () => confirm("Reset Deck Command?", "Deletes your profiles, fan curves, game choices, power use and sleep history. Your games are not touched.", "Reset", () => update(api.resetSettings()), true),
        }]} />
      </Detail>
    );
  }
  const free = storage?.disks[0];
  return (
    <Grid>
      <Cell label="Screen and sound" value={brightness === null ? "Open" : `Brightness ${Math.round(brightness * 100)}%`} onClick={() => open("screen")} />
      <Cell label="Power menu" value="Sleep, restart…" onClick={() => open("power")} />
      <Cell label="Fix problems" value="Sound, Wi-Fi…" onClick={() => open("fix")} />
      <Cell label="Network" value={info?.wifi_powersave == null ? "Open" : `Wi-Fi saving ${info.wifi_powersave ? "on" : "off"}`} onClick={() => open("network")} />
      <Cell label="Storage" value={free ? `${bytes(free.free)} free` : "Measuring…"} disabled={!storage} onClick={() => open("storage")} />
      <Cell label="Updates" value={state.update.version ? `${state.update.version} is ready` : `Version ${state.update.current}`} onClick={() => open("updates")} />
      <Cell label="Deck Command" value={state.config.enabled ? "On" : "Off"} onClick={() => open("about")} />
    </Grid>
  );
}
