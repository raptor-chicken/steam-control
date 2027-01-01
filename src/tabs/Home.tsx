import { PanelSection, PanelSectionRow, SliderField, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import { api, type State, type Telemetry } from "../api";
import { setBrightness, setVolume, type Volume, watchBrightness, watchVolume } from "../steam";
import { update, useTelemetry } from "../store";
import { hours, Note, num, reasonText, Select, Tile, Warning } from "../ui";

export function batteryTime(t: Telemetry | null): { label: string; value: string } {
  const b = t?.battery;
  if (!b) return { label: "Battery", value: "–" };
  const left = b.status === "Discharging" && b.watts > 0.5 ? b.wh_now / b.watts : null;
  return left === null
    ? { label: t!.on_ac ? "Battery, plugged in" : "Battery", value: num(b.percent, "%") }
    : { label: `Battery left, ${num(b.percent, "%")}`, value: hours(left) };
}

export function Home({ state }: { state: State }) {
  const t = useTelemetry();
  const [brightness, showBrightness] = useState<number | null>(null);
  const [volume, showVolume] = useState<Volume | null>(null);
  useEffect(() => watchBrightness(showBrightness), []);
  useEffect(() => watchVolume(showVolume), []);

  const { config, game } = state;
  const own = game ? config.games[game.appid] : undefined;
  const choose = (pid: string) => update(own && game ? api.setGameProfile(game.appid, game.name, pid) : api.setDefaultProfile(pid));
  const options = Object.entries(config.profiles).map(([data, p]) => ({ data, label: p.name }));
  const hottest = Math.max(t?.temps.gpu ?? 0, t?.temps.cpu ?? 0) || null;
  const battery = batteryTime(t);

  return (
    <>
      <PanelSection title={`Now: ${config.profiles[state.active]?.name ?? "–"}`}>
        {!config.enabled && <Warning>Deck Command is off. Turn it on in the System tab.</Warning>}
        {state.update.version && <Note>Version {state.update.version} is ready. Update it in the System tab.</Note>}
        {state.warning && <Warning>{state.warning}</Warning>}
        {state.errors.length > 0 && <Warning>Some settings were not applied: {state.errors.join(", ")}</Warning>}
        {state.fan.error && <Warning>{state.fan.error}</Warning>}
        <Select label={own ? `Profile for ${game!.name}` : "Default profile"} description={reasonText[state.reason]}
          value={own ? own.profile : config.default_profile} options={options} onChange={choose} disabled={!config.enabled} />
        {game && (
          <PanelSectionRow>
            <ToggleField label="Separate profile for this game" description={game.name} checked={!!own} disabled={!config.enabled}
              onChange={(on) => update(api.setGameProfile(game.appid, game.name, on ? state.active : null))} />
          </PanelSectionRow>
        )}
        {state.playtime && (
          <Note>Playtime target: {hours((t?.playtime ?? state.playtime).minutes_left / 60)} to go. It is steering the power limit.</Note>
        )}
      </PanelSection>
      <PanelSection title="Live">
        <PanelSectionRow>
          <div className="dc-grid">
            <Tile label="Chip temperature" value={num(hottest, "°C")} />
            <Tile label={battery.label} value={battery.value} />
            <Tile label={t?.battery?.status === "Charging" ? "Charging at" : "Whole Deck uses"} value={num(t?.battery?.watts, " W", 1)} />
            <Tile label={`Chip power, limit ${num(t?.tdp, " W")}`} value={num(t?.apu_watts, " W", 1)} />
            <Tile label={`GPU, ${num(t?.gpu_mhz, " MHz")}`} value={num(t?.gpu_percent, "%")} />
            <Tile label={`CPU, ${num(t?.cpu_mhz, " MHz")}`} value={num(t?.cpu_percent, "%")} />
            <Tile label={t?.ram_gb ? `RAM of ${t.ram_gb[1].toFixed(0)} GB` : "RAM"} value={num(t?.ram_gb?.[0], " GB", 1)} />
            <Tile label="Fan" value={num(t?.fan_rpm, " RPM")} />
          </div>
        </PanelSectionRow>
      </PanelSection>
      {(brightness !== null || volume) && (
        <PanelSection title="Quick controls">
          {brightness !== null && (
            <PanelSectionRow>
              <SliderField label="Brightness" value={Math.round(brightness * 100)} min={0} max={100} step={1} showValue valueSuffix="%"
                onChange={(v) => { showBrightness(v / 100); setBrightness(v / 100); }} />
            </PanelSectionRow>
          )}
          {volume && (
            <PanelSectionRow>
              <SliderField label="Volume" value={Math.round(volume.value * 100)} min={0} max={100} step={1} showValue valueSuffix="%"
                onChange={(v) => { showVolume({ ...volume, value: v / 100 }); setVolume(volume.device, v / 100); }} />
            </PanelSectionRow>
          )}
        </PanelSection>
      )}
    </>
  );
}
