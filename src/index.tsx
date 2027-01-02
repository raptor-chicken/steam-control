import { addEventListener, definePlugin, removeEventListener, toaster } from "@decky/api";
import { DialogButton, Focusable, staticClasses } from "@decky/ui";
import { type FC, type ReactNode, useEffect, useState } from "react";
import { FaBatteryThreeQuarters, FaBolt, FaCog, FaFan, FaGamepad, FaHome, FaSlidersH } from "react-icons/fa";
import { api, type Reason, type State } from "./api";
import { LevelKeeper } from "./levels";
import { setBrightness, setVolume, watchBrightness, watchRunningGame, watchVolume } from "./steam";
import { setState, update, useAppState, watchState } from "./store";
import { Battery } from "./tabs/Battery";
import { Fan } from "./tabs/Fan";
import { Games } from "./tabs/Games";
import { Home } from "./tabs/Home";
import { Power } from "./tabs/Power";
import { System } from "./tabs/System";
import { CSS, forgetOpened, hours, Note, reasonText, Warning } from "./ui";

export interface TabProps {
  state: State;
  go: (tab: string) => void;
}
const TABS: { id: string; label: string; icon: ReactNode; view: FC<TabProps> }[] = [
  { id: "home", label: "Home", icon: <FaHome />, view: Home },
  { id: "power", label: "Power", icon: <FaBolt />, view: Power },
  { id: "fan", label: "Fan", icon: <FaFan />, view: Fan },
  { id: "battery", label: "Battery", icon: <FaBatteryThreeQuarters />, view: Battery },
  { id: "games", label: "Games", icon: <FaGamepad />, view: Games },
  { id: "system", label: "System", icon: <FaCog />, view: System },
];
let lastTab = "home";

function Content() {
  const state = useAppState();
  // The counter remounts a tab when its button is pressed again, which returns to its first screen.
  const [at, setAt] = useState({ tab: lastTab, visit: 0 });
  useEffect(() => void update(api.getState()), []);
  const go = (tab: string) => {
    lastTab = tab;
    forgetOpened();
    setAt((was) => ({ tab, visit: was.visit + 1 }));
  };
  const View = (TABS.find((t) => t.id === at.tab) ?? TABS[0]).view;
  return (
    <div className="dc">
      <style>{CSS}</style>
      <Focusable className="dc-line dc-tabs" flow-children="row">
        {TABS.map((t) => (
          <DialogButton key={t.id} className={`dc-tab${t.id === at.tab ? " dc-on" : ""}${t.id === "system" && state?.update.version ? " dc-new" : ""}`} aria-label={t.label} onClick={() => go(t.id)}>
            {t.icon}<span>{t.id === "system" && state?.update.version ? "Update" : t.label}</span>
          </DialogButton>
        ))}
      </Focusable>
      {state && !state.config.enabled && at.tab !== "system" && <Warning>Deck Command is off. Turn it on in System.</Warning>}
      {state ? <View key={at.visit} state={state} go={go} /> : <Note>Loading…</Note>}
    </div>
  );
}

export default definePlugin(() => {
  const keeper = new LevelKeeper({
    setBrightness, setVolume, now: () => Date.now(),
    save: (game, levels) => void api.setGameLevels(game.appid, game.name, levels).then(setState)
      .catch((e) => console.error("[Deck Command] saving levels", e)),
    later: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
  });
  const stopLevels = [
    watchState(({ game, config }) => keeper.sync(game, game && config.enabled ? config.levels[game.appid] : undefined)),
    watchBrightness((value) => keeper.onBrightness(value)),
    watchVolume((output) => keeper.onOutput(output)),
  ];
  const stopWatching = watchRunningGame((game) => {
    api.setRunningGame(game?.appid ?? null, game?.name ?? "").then(setState)
      .catch((e) => console.error("[Deck Command] game change", e));
  });
  const onSwitch = (profile: string, reason: Reason) => {
    toaster.toast({ title: `${profile} profile`, body: reasonText[reason], duration: 2500 });
    api.getState().then(setState).catch(() => {});
  };
  const listener = addEventListener<[profile: string, reason: Reason]>("profile_switched", onSwitch);
  const onUpdate = (version: string) => {
    toaster.toast({ title: "Deck Command", body: `Version ${version} is ready. Open the System tab to update.` });
    api.getState().then(setState).catch(() => {});
  };
  const updateListener = addEventListener<[version: string]>("update_available", onUpdate);
  const onBadSleep = (used: number, minutes: number) => {
    toaster.toast({ title: `Sleep used ${Math.round(used)}% in ${hours(minutes / 60)}`, body: "That's high. See the Battery tab." });
  };
  const sleepListener = addEventListener<[used: number, minutes: number]>("bad_sleep", onBadSleep);
  return {
    name: "Deck Command",
    titleView: <div className={staticClasses.Title}>Deck Command</div>,
    content: <Content />,
    icon: <FaSlidersH />,
    onDismount() {
      stopWatching();
      stopLevels.forEach((stop) => stop());
      keeper.leave();
      removeEventListener("profile_switched", listener);
      removeEventListener("update_available", updateListener);
      removeEventListener("bad_sleep", sleepListener);
    },
  };
});
