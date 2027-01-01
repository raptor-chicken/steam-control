import { Field, PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import { api, attempt, type Game, type GameStorage, type State } from "../api";
import { LAUNCH_TOGGLES, isOn, setToggle } from "../launchOptions";
import {
  type AppDetails, compatTools, getResolution, isShortcut, setCompatTool, setLaunchOptions, setResolution, watchAppDetails,
} from "../steam";
import { update } from "../store";
import { Buttons, bytes, confirm, Note, Select } from "../ui";

const RESOLUTIONS = ["Default", "Native", "1280x800", "1280x720", "1152x720", "1024x640", "960x600", "1920x1080", "1920x1200"];

function Compatibility({ game }: { game: Game }) {
  const { appid } = game;
  const [details, setDetails] = useState<AppDetails | null>(null);
  const [tools, setTools] = useState<{ name: string; label: string }[]>([]);
  const [resolution, showResolution] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    compatTools(appid).then((list) => current && setTools(list));
    getResolution(appid).then((value) => current && showResolution(value));
    const stop = watchAppDetails(appid, (d) => current && setDetails(d));
    return () => { current = false; stop(); };
  }, [appid]);
  if (!details) return <Note>Waiting for Steam to share this game's settings.</Note>;

  const launch = (text: string) => { setDetails({ ...details, launchOptions: text }); setLaunchOptions(appid, text); };
  return (
    <>
      {tools.length > 0 && (
        <Select label="Proton version" value={details.compatTool} onChange={(name) => { setDetails({ ...details, compatTool: name }); setCompatTool(appid, name); }}
          options={[{ data: "", label: "Steam decides" }, ...tools.map((t) => ({ data: t.name, label: t.label }))]} />
      )}
      {resolution !== null && (
        <Select label="Game resolution" description="Lower is faster and uses less battery" value={resolution}
          options={[...new Set([resolution, ...RESOLUTIONS])].map((r) => ({ data: r, label: r }))}
          onChange={(value) => { showResolution(value); setResolution(appid, value); }} />
      )}
      {LAUNCH_TOGGLES.map((t) => (
        <PanelSectionRow key={t.id}>
          <ToggleField label={t.label} description={t.description} checked={isOn(details.launchOptions, t)}
            onChange={(on) => launch(setToggle(details.launchOptions, t, on))} />
        </PanelSectionRow>
      ))}
      <PanelSectionRow>
        <Field label="Launch options" childrenLayout="below" focusable description={details.launchOptions || "None"} />
      </PanelSectionRow>
      <Note>Changes apply the next time the game starts.</Note>
    </>
  );
}

function Storage({ game, running }: { game: Game; running: boolean }) {
  const { appid, name } = game;
  const [size, setSize] = useState<GameStorage | null>(null);
  const [busy, setBusy] = useState(true);
  const act = async (work: Promise<GameStorage>) => {
    setBusy(true);
    const next = await attempt(work);
    if (next) setSize(next);
    setBusy(false);
  };
  useEffect(() => void act(api.gameStorage(appid)), [appid]);
  if (!size) return <Note>{busy ? "Measuring…" : "Could not read this game's storage."}</Note>;
  const off = busy || running;
  return (
    <>
      <PanelSectionRow><Field label="Shader cache" focusable>{bytes(size.shader)}</Field></PanelSectionRow>
      <Buttons items={[{
        label: "Clear shader cache", disabled: off || !size.shader,
        onClick: () => confirm("Clear the shader cache?", `Frees ${bytes(size.shader)}. ${name} may stutter at first while it rebuilds.`, "Clear", () => act(api.clearShaders(appid))),
      }]} />
      {size.has_prefix && (
        <>
          <PanelSectionRow><Field label="Proton files" description="Windows settings, and saves for some games" focusable>{bytes(size.prefix)}</Field></PanelSectionRow>
          <Buttons items={[{
            label: "Reset Proton files", disabled: off || size.has_backup,
            onClick: () => confirm(`Reset Proton files for ${name}?`, "Fixes many games that stopped starting. The old files, including any saves inside, are kept as a backup you can restore.", "Reset", () => act(api.resetPrefix(appid))),
          }]} />
        </>
      )}
      {size.has_backup && (
        <>
          <PanelSectionRow><Field label="Backup" description="From your last reset" focusable>{bytes(size.backup)}</Field></PanelSectionRow>
          <Buttons items={[
            { label: "Restore", disabled: off, onClick: () => confirm("Restore the backup?", size.has_prefix ? "The current files become the new backup, so nothing is lost." : "The game gets its old files back.", "Restore", () => act(api.restorePrefix(appid))) },
            { label: "Delete", disabled: off, onClick: () => confirm("Delete the backup?", `Frees ${bytes(size.backup)}. Saves that exist only in this backup are gone for good.`, "Delete for good", () => act(api.deletePrefixBackup(appid)), true) },
          ]} />
        </>
      )}
      {running && <Note>Close the game to change its files.</Note>}
    </>
  );
}

export function Games({ state }: { state: State }) {
  const [installed, setInstalled] = useState<Game[]>([]);
  const [picked, pick] = useState<string | null>(state.game?.appid ?? null);
  useEffect(() => void attempt(api.listGames()).then((list) => list && setInstalled(list)), []);

  const games = new Map(installed.map((g) => [g.appid, g]));
  // Non-Steam games are not in the library files, but appear once they have run or have a profile.
  for (const [appid, g] of Object.entries(state.config.games)) if (!games.has(appid)) games.set(appid, { appid, name: g.name });
  if (state.game && !games.has(state.game.appid)) games.set(state.game.appid, state.game);
  const game = picked ? games.get(picked) : undefined;
  const assigned = game ? state.config.games[game.appid]?.profile ?? null : null;
  return (
    <>
      <PanelSection title="Game">
        <Select label="Choose a game" description={game && game.appid === state.game?.appid ? "Running now" : undefined} value={game?.appid ?? null}
          options={[...games.values()].map((g) => ({ data: g.appid, label: g.name }))} onChange={pick} />
        {!game && <Note>Non-Steam games appear here while they are running.</Note>}
        {game && (
          <Select label="Power profile" value={assigned} onChange={(pid) => update(api.setGameProfile(game.appid, game.name, pid))}
            options={[{ data: null, label: "Use the default profile" }, ...Object.entries(state.config.profiles).map(([data, p]) => ({ data, label: p.name }))]} />
        )}
      </PanelSection>
      {game && <PanelSection title="Compatibility"><Compatibility key={game.appid} game={game} /></PanelSection>}
      {game && (
        <PanelSection title={isShortcut(game.appid) ? "Files (non-Steam game)" : "Files"}>
          <Storage key={game.appid} game={game} running={game.appid === state.game?.appid} />
        </PanelSection>
      )}
    </>
  );
}
