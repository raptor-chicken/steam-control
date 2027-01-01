import { useEffect, useState } from "react";
import { api, attempt, type Game, type GameStorage } from "../api";
import type { TabProps } from "../index";
import { isOn, LAUNCH_TOGGLES, setToggle } from "../launchOptions";
import { type AppDetails, compatTools, getResolution, setCompatTool, setLaunchOptions, setResolution, watchAppDetails } from "../steam";
import { update } from "../store";
import { Buttons, bytes, Cell, choiceLabel, Choices, confirm, Detail, Grid, Note, Pages, Pick, Stats, Switch } from "../ui";

const RESOLUTIONS = ["Default", "Native", "1280x800", "1280x720", "1152x720", "1024x640", "960x600", "1920x1080", "1920x1200"];
type View = "game" | "profile" | "proton" | "resolution" | "fixes" | "files" | "levels" | null;
let lastGame: string | null = null;

function Files({ game, running, size, busy, act, back }: {
  game: Game; running: boolean; size: GameStorage; busy: boolean; act: (work: Promise<GameStorage>) => void; back: () => void;
}) {
  const { appid, name } = game;
  return (
    <Detail title="Game files" onBack={back}>
      <Stats items={[["Shader cache", bytes(size.shader)], ["Proton files", size.has_prefix ? bytes(size.prefix) : "None"]]} />
      {running && <Note>Close the game to change its files.</Note>}
      <Buttons cols={1} busy={busy} items={[
        { label: "Clear shader cache", disabled: running || !size.shader, onClick: () => confirm("Clear the shader cache?", `Frees ${bytes(size.shader)}. ${name} may stutter at first while it rebuilds.`, "Clear", () => act(api.clearShaders(appid))) },
        ...(size.has_prefix ? [{
          label: "Reset Proton files", disabled: running || size.has_backup,
          onClick: () => confirm(`Reset Proton files for ${name}?`, "Fixes many games that stopped starting. The old files, including any saves inside, are kept as a backup you can restore.", "Reset", () => act(api.resetPrefix(appid))),
        }] : []),
      ]} />
      {size.has_backup && (
        <>
          <Note>You have a backup from your last reset ({bytes(size.backup)}).</Note>
          <Buttons busy={busy} items={[
            { label: "Restore backup", disabled: running, onClick: () => confirm("Restore the backup?", size.has_prefix ? "The current files become the new backup, so nothing is lost." : "The game gets its old files back.", "Restore", () => act(api.restorePrefix(appid))) },
            { label: "Delete backup", disabled: running, onClick: () => confirm("Delete the backup?", `Frees ${bytes(size.backup)}. Saves that exist only in this backup are gone for good.`, "Delete for good", () => act(api.deletePrefixBackup(appid)), true) },
          ]} />
        </>
      )}
    </Detail>
  );
}

function GameSettings({ game, state, view, open, top }: {
  game: Game; state: TabProps["state"]; view: View; open: (view: View) => void; top: React.ReactNode;
}) {
  const { appid, name } = game;
  const [details, setDetails] = useState<AppDetails | null>(null);
  const [tools, setTools] = useState<{ data: string; label: string }[]>([]);
  const [resolution, showResolution] = useState<string | null>(null);
  const [size, setSize] = useState<GameStorage | null>(null);
  const [busy, setBusy] = useState(false);
  const back = () => open(null);
  const act = async (work: Promise<GameStorage>) => {
    setBusy(true);
    const next = await attempt(work);
    if (next) setSize(next);
    setBusy(false);
  };
  useEffect(() => {
    let current = true;
    compatTools(appid).then((list) => current && setTools([{ data: "", label: "Steam decides" }, ...list.map((t) => ({ data: t.name, label: t.label }))]));
    getResolution(appid).then((value) => current && showResolution(value));
    attempt(api.gameStorage(appid)).then((next) => current && next && setSize(next));
    const stop = watchAppDetails(appid, (d) => current && setDetails(d));
    return () => { current = false; stop(); };
  }, [appid]);

  const profiles = [{ data: null, label: "Use the default" }, ...Object.entries(state.config.profiles).map(([data, p]) => ({ data, label: p.name }))];
  const assigned = state.config.games[appid]?.profile ?? null;
  if (view === "profile") return <Pick title="Power profile" cols={2} options={profiles} value={assigned} onBack={back} onPick={(pid) => update(api.setGameProfile(appid, name, pid))} />;
  if (view === "proton" && details) return <Pick title="Proton version" options={tools} value={details.compatTool} onBack={back} onPick={(tool) => { setDetails({ ...details, compatTool: tool }); setCompatTool(appid, tool); }} />;
  if (view === "resolution" && resolution !== null) {
    return <Pick title="Game resolution" cols={2} hint="Lower is faster and uses less battery." value={resolution} onBack={back}
      options={[...new Set([resolution, ...RESOLUTIONS])].map((r) => ({ data: r, label: r }))} onPick={(value) => { showResolution(value); setResolution(appid, value); }} />;
  }
  if (view === "files" && size) return <Files game={game} running={appid === state.game?.appid} size={size} busy={busy} act={act} back={back} />;
  if (view === "fixes" && details) {
    const launch = (text: string) => { setDetails({ ...details, launchOptions: text }); setLaunchOptions(appid, text); };
    return (
      <Detail title="Quick fixes, from next launch" onBack={back}>
        <Pages per={3}>
          {LAUNCH_TOGGLES.map((t) => <Switch key={t.id} label={t.label} hint={t.description} on={isOn(details.launchOptions, t)} onChange={(on) => launch(setToggle(details.launchOptions, t, on))} />)}
        </Pages>
      </Detail>
    );
  }
  const levels = state.config.levels[appid];
  const percent = (v: number) => `${Math.round(v * 100)}%`;
  if (view === "levels") {
    const known: [string, string][] = levels ? [
      ...(levels.brightness !== null ? [["Brightness", percent(levels.brightness)] as [string, string]] : []),
      ...Object.entries(levels.volumes).slice(-3).map(([output, v]): [string, string] => [output, percent(v)]),
    ] : [];
    return (
      <Detail title="Screen and sound" onBack={back}>
        <Switch label="Remember for this game" hint="Your usual levels return when it closes" on={!!levels}
          onChange={(on) => update(api.setGameLevels(appid, name, on ? { brightness: null, volumes: {} } : null))} />
        <Note>{levels ? "Change brightness or volume while playing and it sticks to this game. Speakers and headphones are kept apart." : "Useful for a game that is always too dark or too loud."}</Note>
        {known.length > 0 && <Stats items={known} />}
      </Detail>
    );
  }
  const fixes = details ? LAUNCH_TOGGLES.filter((t) => isOn(details.launchOptions, t)).length : 0;
  return (
    <>
      {top}
      <Grid>
        <Cell label="Power profile" value={choiceLabel(profiles, assigned)} onClick={() => open("profile")} />
        <Cell label="Game files" value={size ? bytes(size.shader + size.prefix + size.backup) : "Measuring…"} disabled={!size} onClick={() => open("files")} />
        <Cell label="Proton version" value={details ? choiceLabel(tools, details.compatTool) : "Waiting…"} disabled={!details || tools.length < 2} onClick={() => open("proton")} />
        <Cell label="Resolution" value={resolution ?? "Not available"} disabled={resolution === null} onClick={() => open("resolution")} />
      </Grid>
      <Grid>
        <Cell label="Quick fixes" value={fixes ? `${fixes} on` : "None on"} disabled={!details} onClick={() => open("fixes")} />
        <Cell label="Screen and sound" value={levels ? "Remembered" : "Same as usual"} onClick={() => open("levels")} />
      </Grid>
    </>
  );
}

export function Games({ state }: TabProps) {
  const [installed, setInstalled] = useState<Game[]>([]);
  const [picked, setPicked] = useState<string | null>(state.game?.appid ?? lastGame);
  const [view, open] = useState<View>(null);
  const pick = (appid: string) => { lastGame = appid; setPicked(appid); open(null); };
  useEffect(() => void attempt(api.listGames()).then((list) => list && setInstalled(list)), []);

  // The running game and games with their own profile come first. That also covers
  // non-Steam games, which are not in the library files.
  const games = new Map<string, Game>();
  if (state.game) games.set(state.game.appid, state.game);
  for (const [appid, g] of Object.entries(state.config.games)) if (!games.has(appid)) games.set(appid, { appid, name: g.name });
  for (const g of installed) if (!games.has(g.appid)) games.set(g.appid, g);
  const game = picked ? games.get(picked) : undefined;

  const all = [...games.values()];
  const list = (
    <Pages key={all.length} per={5} start={all.findIndex((g) => g.appid === picked)}>
      {all.map((g) => <Choices key={g.appid} options={[{ data: g.appid, label: g.name }]} value={picked} onPick={pick} />)}
    </Pages>
  );
  if (view === "game") return <Detail title="Choose a game" onBack={() => open(null)}>{list}</Detail>;
  if (!game) return <><Note>Choose a game. Non-Steam games show up here while they are running.</Note>{list}</>;
  const top = <Grid cols={1}><Cell label={game.appid === state.game?.appid ? "Game, running now" : "Game"} value={game.name} onClick={() => open("game")} /></Grid>;
  return <GameSettings key={game.appid} game={game} state={state} view={view} open={open} top={top} />;
}
