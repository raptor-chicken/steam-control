// Everything that talks to Steam's own, undocumented client API. Each call is guarded,
// because Valve can rename or remove these in any Steam update.
import { Router } from "@decky/ui";
import type { Game } from "./api";
import type { Output } from "./levels";

const client = (): any => (window as any).SteamClient;
export const isShortcut = (appid: string) => Number(appid) >= 2 ** 31;

export function runningGame(): Game | null {
  try {
    const app: any = Router?.MainRunningApp;
    return app?.appid ? { appid: String(app.appid), name: app.display_name || `Game ${app.appid}` } : null;
  } catch {
    return null;
  }
}

/** Calls back with the current game now and on every start, stop or switch. */
export function watchRunningGame(onChange: (game: Game | null) => void): () => void {
  let last: string | null | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const check = () => {
    const game = runningGame();
    if ((game?.appid ?? null) === last) return;
    last = game?.appid ?? null;
    onChange(game);
  };
  check();
  let registration: any;
  try {
    registration = client().GameSessions.RegisterForAppLifetimeNotifications(() => {
      // Steam updates MainRunningApp shortly after this event, sometimes seconds later.
      for (const delay of [300, 2000, 6000]) {
        const timer = setTimeout(() => { timers.delete(timer); check(); }, delay);
        timers.add(timer);
      }
    });
  } catch (e) {
    console.error("[Deck Command] cannot watch games", e);
  }
  return () => {
    registration?.unregister?.();
    timers.forEach(clearTimeout);
  };
}

export interface AppDetails { launchOptions: string; compatTool: string }

export function watchAppDetails(appid: string, onChange: (details: AppDetails) => void): () => void {
  try {
    const reg = client().Apps.RegisterForAppDetails(Number(appid), (d: any) => d && onChange({
      launchOptions: (isShortcut(appid) ? d.strShortcutLaunchOptions : d.strLaunchOptions) ?? "",
      compatTool: d.strCompatToolName ?? "",
    }));
    return () => reg?.unregister?.();
  } catch (e) {
    console.error("[Deck Command] cannot read game settings", e);
    return () => {};
  }
}

export function setLaunchOptions(appid: string, text: string) {
  const apps = client().Apps;
  if (isShortcut(appid)) apps.SetShortcutLaunchOptions(Number(appid), text);
  else apps.SetAppLaunchOptions(Number(appid), text);
}

export async function compatTools(appid: string): Promise<{ name: string; label: string }[]> {
  try {
    const tools = await client().Apps.GetAvailableCompatTools(Number(appid));
    return tools.map((t: any) => ({ name: t.strToolName, label: t.strDisplayName || t.strToolName }));
  } catch {
    return [];
  }
}
export const setCompatTool = (appid: string, name: string) => client().Apps.SpecifyCompatTool(Number(appid), name);

export async function getResolution(appid: string): Promise<string | null> {
  try {
    return (await client().Apps.GetResolutionOverrideForApp(Number(appid))) || "Default";
  } catch {
    return null;
  }
}
export const setResolution = (appid: string, value: string) => client().Apps.SetAppResolutionOverride(Number(appid), value);

export function watchBrightness(onChange: (value: number) => void): () => void {
  try {
    const reg = client().System.Display.RegisterForBrightnessChanges((d: any) => onChange(d.flBrightness));
    return () => reg?.unregister?.();
  } catch {
    return () => {};
  }
}
export const setBrightness = (value: number) => client()?.System?.Display?.SetBrightness?.(value);

const OUTPUT = 1;
export function watchVolume(onChange: (output: Output) => void): () => void {
  try {
    const audio = client().System.Audio;
    const read = async () => {
      const info = await audio.GetDevices();
      const device = info?.vecDevices?.find((d: any) => d.id === info.activeOutputDeviceId);
      if (device) onChange({ device: device.id, name: device.sName || `Output ${device.id}`, value: device.flOutputVolume });
    };
    const reread = () => void read().catch(() => {});
    reread();
    // Plugging in headphones changes the active output a moment later.
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const soon = () => void timers.add(setTimeout(reread, 800));
    const regs = [audio.RegisterForDeviceVolumeChanged(reread), audio.RegisterForDeviceAdded?.(soon), audio.RegisterForDeviceRemoved?.(soon)];
    return () => {
      regs.forEach((reg: any) => reg?.unregister?.());
      timers.forEach(clearTimeout);
    };
  } catch {
    return () => {};
  }
}
export const setVolume = (device: number, value: number) => client()?.System?.Audio?.SetDeviceVolume?.(device, OUTPUT, value);

export const power = {
  restartSteam: () => client().User.StartRestart(false),
  desktop: () => client().System.SwitchToDesktop(),
  sleep: () => client().System.SuspendPC(),
  restart: () => client().System.RestartPC(),
  shutdown: () => client().System.ShutdownPC(),
};
