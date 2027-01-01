import {
  ConfirmModal, DialogButton, DropdownItem, Focusable, ModalRoot, PanelSectionRow, showModal, SliderField, TextField, ToggleField,
} from "@decky/ui";
import { type ReactNode, useState } from "react";
import type { Points, Reason } from "./api";

export const CSS = `
.dc-tabs { display: flex; gap: 4px; padding: 4px 12px 8px; }
.dc-tabs .dc-tab { min-width: 0; flex: 1; height: 36px; padding: 0; display: flex; align-items: center; justify-content: center; font-size: 17px; }
.dc-tabs .dc-tab.dc-on { background: #1a9fff; color: #fff; }
.dc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 6px 0; }
.dc-tile { background: rgba(255,255,255,.06); border-radius: 4px; padding: 7px 9px; min-width: 0; }
.dc-tile b { display: block; font-size: 17px; line-height: 1.25; font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dc-tile span { font-size: 11px; color: #a9b4be; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-note { font-size: 12px; line-height: 1.4; color: #a9b4be; padding: 4px 0 8px; }
.dc-warn { font-size: 12px; line-height: 1.4; color: #ffd479; background: rgba(255,190,60,.12); border-radius: 4px; padding: 8px 10px; margin: 4px 0 8px; }
.dc-row { display: flex; gap: 6px; padding: 6px 0; }
.dc-row > * { flex: 1; min-width: 0 !important; padding: 8px 6px !important; font-size: 13px !important; }
.dc-graph { display: block; width: 100%; touch-action: none; }
`;

export const Note = ({ children }: { children: ReactNode }) => (
  <PanelSectionRow><div className="dc-note">{children}</div></PanelSectionRow>
);
export const Warning = ({ children }: { children: ReactNode }) => (
  <PanelSectionRow><div className="dc-warn">{children}</div></PanelSectionRow>
);
export const Tile = ({ label, value }: { label: string; value: string }) => (
  <div className="dc-tile"><b>{value}</b><span>{label}</span></div>
);

export function Buttons({ items }: { items: { label: string; onClick: () => void; disabled?: boolean }[] }) {
  return (
    <PanelSectionRow>
      <Focusable className="dc-row" flow-children="row">
        {items.map((b) => <DialogButton key={b.label} disabled={b.disabled} onClick={b.onClick}>{b.label}</DialogButton>)}
      </Focusable>
    </PanelSectionRow>
  );
}

interface Choice { data: any; label: string }
export function Select(props: {
  label: string; description?: ReactNode; value: any; options: Choice[]; onChange: (value: any) => void; disabled?: boolean;
}) {
  return (
    <PanelSectionRow>
      <DropdownItem
        label={props.label} description={props.description} layout="below" disabled={props.disabled}
        rgOptions={props.options} selectedOption={props.value} menuLabel={props.label} strDefaultLabel="Choose"
        onChange={(o) => props.onChange(o.data)}
      />
    </PanelSectionRow>
  );
}

export const LEAVE = "Steam decides";
export const triState: Choice[] = [{ data: null, label: LEAVE }, { data: true, label: "On" }, { data: false, label: "Off" }];

/** A setting that is either left to Steam or held at a value. */
export function OptionalSlider(props: {
  label: string; value: number | null; start: number; min: number; max: number; step: number; suffix: string;
  onChange: (value: number | null) => void;
}) {
  const on = props.value !== null;
  return (
    <>
      <PanelSectionRow>
        <ToggleField label={props.label} description={on ? undefined : LEAVE} checked={on}
          bottomSeparator={on ? "none" : "standard"} onChange={(v) => props.onChange(v ? props.start : null)} />
      </PanelSectionRow>
      {on && (
        <PanelSectionRow>
          <SliderField value={props.value!} min={props.min} max={props.max} step={props.step} valueSuffix={props.suffix}
            showValue onChange={props.onChange} />
        </PanelSectionRow>
      )}
    </>
  );
}

export function confirm(title: string, body: string, action: string, onOK: () => void, destructive = false) {
  showModal(<ConfirmModal strTitle={title} strDescription={body} strOKButtonText={action} bDestructiveWarning={destructive} onOK={onOK} />);
}

function NameModal({ title, initial, onSave, closeModal }: {
  title: string; initial: string; onSave: (name: string) => void; closeModal?: () => void;
}) {
  const [name, setName] = useState(initial);
  const save = () => { onSave(name.trim()); closeModal?.(); };
  return (
    <ModalRoot closeModal={closeModal} onCancel={closeModal}>
      <h2 style={{ margin: "0 0 12px" }}>{title}</h2>
      <TextField label="Name" value={name} onChange={(e) => setName(e.target.value.slice(0, 32))} />
      <Focusable className="dc-row" flow-children="row" style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <DialogButton disabled={!name.trim()} onClick={save}>Save</DialogButton>
        <DialogButton onClick={closeModal}>Cancel</DialogButton>
      </Focusable>
    </ModalRoot>
  );
}
export const askName = (title: string, initial: string, onSave: (name: string) => void) =>
  showModal(<NameModal title={title} initial={initial} onSave={onSave} />);

export const reasonText: Record<Reason, string> = {
  default: "Your default profile",
  game: "Set for this game",
  charger: "On because the charger is connected",
  low_battery: "On because the battery is low",
  paused: "Deck Command is off",
};

export const num = (value: number | null | undefined, unit: string, digits = 0) =>
  value === null || value === undefined ? "–" : `${value.toFixed(digits)}${unit}`;
export const hours = (h: number) => {
  const minutes = Math.round(h * 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};
export const bytes = (b: number) => {
  if (b < 1e6) return b ? "under 1 MB" : "0 MB";
  return b < 1e9 ? `${Math.round(b / 1e6)} MB` : `${(b / 1e9).toFixed(1)} GB`;
};

// ---- fan graph ------------------------------------------------------------
const W = 268, H = 150, L = 26, R = 8, T = 8, B = 20, TOP = 7300;
const x = (temp: number) => L + ((temp - 40) / 55) * (W - L - R);
const y = (rpm: number) => T + (1 - rpm / TOP) * (H - T - B);

export function FanGraph({ points, temp, rpm, onEdit }: {
  points: Points; temp: number | null; rpm: number | null; onEdit: (index: number, rpm: number) => void;
}) {
  const [held, setHeld] = useState<number | null>(null);
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { px: ((e.clientX - box.left) / box.width) * W, py: ((e.clientY - box.top) / box.height) * H };
  };
  const edit = (index: number, py: number) => {
    const raw = (1 - (py - T) / (H - T - B)) * TOP;
    onEdit(index, Math.max(0, Math.min(TOP, Math.round(raw / 100) * 100)));
  };
  const line = [[40, points[0][1]], ...points, [95, TOP]].map(([t, r]) => `${x(t)},${y(r)}`).join(" ");
  return (
    <svg className="dc-graph" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Fan curve"
      onPointerDown={(e) => {
        const { px, py } = at(e);
        const nearest = points.reduce((best, p, i) => (Math.abs(x(p[0]) - px) < Math.abs(x(points[best][0]) - px) ? i : best), 0);
        e.currentTarget.setPointerCapture(e.pointerId);
        setHeld(nearest);
        edit(nearest, py);
      }}
      onPointerMove={(e) => held !== null && edit(held, at(e).py)}
      onPointerUp={() => setHeld(null)} onPointerCancel={() => setHeld(null)}>
      {[0, 2000, 4000, 6000].map((r) => (
        <g key={r}>
          <line x1={L} x2={W - R} y1={y(r)} y2={y(r)} stroke="rgba(255,255,255,.1)" />
          <text x={L - 5} y={y(r) + 3} fontSize="10.5" fill="#a9b4be" textAnchor="end">{r / 1000}k</text>
        </g>
      ))}
      {[45, 55, 65, 75, 85].map((t) => (
        <text key={t} x={x(t)} y={H - 6} fontSize="10.5" fill="#a9b4be" textAnchor="middle">{t}°</text>
      ))}
      <polyline points={line} fill="none" stroke="#1a9fff" strokeWidth="2" strokeLinejoin="round" />
      {points.map(([t, r], i) => <circle key={t} cx={x(t)} cy={y(r)} r={held === i ? 7 : 4.5} fill="#1a9fff" stroke="#0e141b" strokeWidth="1.5" />)}
      {temp !== null && temp >= 40 && temp <= 95 && (
        <g>
          <line x1={x(temp)} x2={x(temp)} y1={T} y2={H - B} stroke="#ffd479" strokeDasharray="3 3" />
          {rpm !== null && <circle cx={x(temp)} cy={y(Math.min(TOP, rpm))} r="3.5" fill="#ffd479" />}
        </g>
      )}
    </svg>
  );
}
