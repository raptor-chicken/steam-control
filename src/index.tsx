import { addEventListener, definePlugin, removeEventListener, toaster } from "@decky/api";
import { DialogButton, Focusable, staticClasses } from "@decky/ui";
import { type FC, type ReactNode, useEffect, useState } from "react";
import { FaBatteryThreeQuarters, FaBolt, FaCog, FaFan, FaGamepad, FaHome, FaSlidersH } from "react-icons/fa";
import { api, type Reason, type State } from "./api";
import { watchRunningGame } from "./steam";
import { setState, update, useAppState } from "./store";
import { Battery } from "./tabs/Battery";
import { Fan } from "./tabs/Fan";
import { Games } from "./tabs/Games";
import { Home } from "./tabs/Home";
import { Power } from "./tabs/Power";
import { System } from "./tabs/System";
import { CSS, Note, reasonText } from "./ui";

const TABS: { id: string; label: string; icon: ReactNode; view: FC<{ state: State }> }[] = [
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
  const [id, setId] = useState(lastTab);
  useEffect(() => void update(api.getState()), []);
  const tab = TABS.find((t) => t.id === id) ?? TABS[0];
  const View = tab.view;
  return (
    <>
      <style>{CSS}</style>
      <Focusable className="dc-tabs" flow-children="row">
        {TABS.map((t) => (
          <DialogButton key={t.id} className={`dc-tab${t.id === id ? " dc-on" : ""}`} aria-label={t.label}
            onOKActionDescription={`Open ${t.label}`} onClick={() => { lastTab = t.id; setId(t.id); }}>
            {t.icon}
          </DialogButton>
        ))}
      </Focusable>
      {state ? <View state={state} /> : <Note>Loading…</Note>}
    </>
  );
}

export default definePlugin(() => {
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
  return {
    name: "Deck Command",
    titleView: <div className={staticClasses.Title}>Deck Command</div>,
    content: <Content />,
    icon: <FaSlidersH />,
    onDismount() {
      stopWatching();
      removeEventListener("profile_switched", listener);
      removeEventListener("update_available", updateListener);
    },
  };
});
