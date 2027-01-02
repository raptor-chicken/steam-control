import { ConfirmModal, DialogButton, Focusable, ModalRoot, showModal, TextField } from "@decky/ui";
import { Children, type ReactNode, useEffect, useRef, useState } from "react";
import type { Points, Reason } from "./api";

// Every screen is meant to fit the Quick Access panel without scrolling. Steam's own
// fields are tall, so only sliders use them; everything else is one of the tiles below.
export const CSS = `
.dc { padding: 0 12px; color: #fff; line-height: 1.3; }
.dc button { box-sizing: border-box; min-width: 0 !important; margin: 0 !important; border-radius: 6px; line-height: 1.25 !important; color: #fff; }
.dc button * { pointer-events: none; }
.dc-line { display: flex; gap: 6px; margin-bottom: 6px; }
.dc-line > * { flex: 1 1 0; min-width: 0 !important; }
.dc button.dc-tab { height: 42px !important; padding: 4px 0 2px !important; display: flex; flex-direction: column; align-items: center; justify-content: space-between; font-size: 18px; background: transparent !important; color: #c7d0d9; }
.dc button.dc-tab span { font-size: 11px; letter-spacing: -.1px; }
.dc button.dc-new:not(.dc-on) { color: #ffd479; }
.dc .dc-tabs { gap: 2px; margin-bottom: 8px; border-bottom: 1px solid rgba(255,255,255,.14); padding-bottom: 6px; }
.dc button.dc-cell { width: auto; height: auto !important; min-height: 48px; padding: 6px 10px !important; text-align: left; display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,.1) !important; }
.dc button.dc-cell > div { flex: 1; min-width: 0; }
.dc button.dc-cell b, .dc button.dc-cell i { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-style: normal; }
.dc button.dc-cell b { font-size: 14px; font-weight: 600; }
.dc button.dc-cell i { font-size: 12px; line-height: 1.4; color: #c7d0d9; }
.dc button.dc-cell.dc-slim { min-height: 36px; padding: 0 10px !important; }
.dc button.dc-cell.dc-wrap i { white-space: normal; }
.dc button.dc-plain { width: auto; height: 36px !important; min-height: 0; padding: 0 8px !important; text-align: center; font-size: 14px; font-weight: 500; background: rgba(255,255,255,.1) !important; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc button.dc-small { height: 32px !important; padding: 0 !important; font-size: 12.5px; }
/* Three to a row: smaller, and names may take two lines instead of being cut off. */
.dc button.dc-tight { padding: 0 3px !important; font-size: 12.5px; line-height: 1.15 !important; white-space: normal; }
.dc button.dc-on { background: #1a74c4 !important; color: #fff !important; }
.dc button.dc-on i { color: #e6f1fb; }
.dc button:disabled, .dc button.dc-busy { opacity: .45; }
.dc-pill { flex: none; font-size: 12px; font-weight: 700; }
.dc-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.dc button.dc-back { flex: none; width: 38px; height: 34px !important; padding: 0 !important; font-size: 20px; background: rgba(255,255,255,.1) !important; }
.dc-head b { font-size: 16px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-label { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; color: #c7d0d9; margin: 2px 0 6px; }
.dc-label b { color: #fff; font-weight: 600; flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-stat { background: rgba(255,255,255,.05); border-radius: 6px; padding: 4px 9px; }
.dc-stat b { display: block; font-size: 17px; line-height: 1.25; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dc-stat span { display: block; font-size: 12px; color: #c7d0d9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-note { font-size: 13px; line-height: 1.4; color: #c7d0d9; margin: 2px 0 8px; overflow-wrap: anywhere; }
.dc-line-note { font-size: 13px; color: #c7d0d9; margin: -3px 0 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dc-warn { font-size: 13px; line-height: 1.35; color: #ffdb8a; background: rgba(255,190,60,.14); border-radius: 6px; padding: 7px 10px; margin-bottom: 6px; }
.dc-good { color: #8fd66a; } .dc-bad { color: #ffdb8a; }
.dc-pager > div { align-self: center; text-align: center; font-size: 13px; color: #c7d0d9; }
.dc-graph { display: block; width: 100%; touch-action: none; margin-bottom: 4px; }
/* Last, so focus wins over every other button style. The blue edge marks a focused choice that is also the current one. */
.dc button.gpfocus, .dc button:focus-visible { background: #fff !important; color: #0e141b !important; }
.dc button.gpfocus *, .dc button:focus-visible * { color: #0e141b !important; }
.dc button.dc-on.gpfocus, .dc button.dc-on:focus-visible { box-shadow: inset 0 0 0 3px #1a74c4 !important; }
`;

export const Note = ({ children }: { children: ReactNode }) => <div className="dc-note">{children}</div>;
export const Warning = ({ children }: { children: ReactNode }) => <div className="dc-warn">{children}</div>;
export const Label = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="dc-label"><b>{title}</b><span>{children}</span></div>
);

/** Lays children out in rows. Separate rows keep controller navigation predictable. */
export function Grid({ cols = 2, children }: { cols?: number; children: ReactNode }) {
  const items = Children.toArray(children);
  const rows: ReactNode[][] = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
  return <>{rows.map((row, i) => <Focusable key={i} className="dc-line" flow-children="row">{row}</Focusable>)}</>;
}
export const Stats = ({ cols = 2, items }: { cols?: number; items: [label: string, value: string][] }) => {
  const rows = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
  return <>{rows.map((row, i) => (
    <div key={i} className="dc-line">{row.map(([label, value]) => <div key={label} className="dc-stat"><b>{value}</b><span>{label}</span></div>)}</div>
  ))}</>;
};

// Cells that were opened, so that going back lands on the one you came from.
let opened: string[] = [];
export const forgetOpened = () => { opened = []; };

/** A setting: its name, its value, and a press to open it. */
export function Cell({ label, value, onClick, disabled }: { label: string; value: string; onClick: () => void; disabled?: boolean }) {
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened[opened.length - 1] !== label) return;
    opened.pop();
    text.current?.closest("button")?.focus();
  }, []);
  return (
    <DialogButton className="dc-cell" aria-label={label} disabled={disabled} onClick={() => { opened.push(label); onClick(); }}>
      <div ref={text}><i>{label}</i><b>{value}</b></div>
    </DialogButton>
  );
}

/** An on/off setting that flips when pressed. */
export const Switch = ({ label, hint, on, onChange, disabled, slim }: {
  label: string; hint?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean; slim?: boolean;
}) => (
  <Grid cols={1}>
    <DialogButton className={`dc-cell dc-wrap${slim ? " dc-slim" : ""}${on ? " dc-on" : ""}`} aria-pressed={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}>
      <div><b>{label}</b>{hint && <i>{hint}</i>}</div><span className="dc-pill">{on ? "ON" : "OFF"}</span>
    </DialogButton>
  </Grid>
);

export interface Action { label: string; onClick: () => void; disabled?: boolean }
/** While `busy`, presses do nothing. The buttons stay enabled, because a disabled one loses controller focus. */
export const Buttons = ({ items, cols, busy }: { items: Action[]; cols?: number; busy?: boolean }) => (
  <Grid cols={cols ?? items.length}>
    {items.map((b, i) => <DialogButton key={i} className={`dc-plain${busy ? " dc-busy" : ""}`} aria-disabled={busy} disabled={b.disabled} onClick={() => { if (!busy) b.onClick(); }}>{b.label}</DialogButton>)}
  </Grid>
);

export interface Choice { data: any; label: string }
/** `onLook` hears which choice has focus. Steam reports that itself when a controller moves; a mouse or keyboard sends the usual event. */
export const Choices = ({ options, value, onPick, onLook, cols = 1, small, disabled }: {
  options: Choice[]; value: any; onPick: (value: any) => void; onLook?: (value: any) => void; cols?: number; small?: boolean; disabled?: boolean;
}) => (
  <Grid cols={cols}>
    {options.map((o) => (
      <DialogButton key={String(o.data)} className={`dc-plain${small ? " dc-small" : cols === 3 ? " dc-tight" : ""}${o.data === value ? " dc-on" : ""}`} aria-pressed={o.data === value}
        {...(onLook && { onGamepadFocus: () => onLook(o.data), onGamepadBlur: () => onLook(null), onFocus: () => onLook(o.data), onBlur: () => onLook(null) })}
        disabled={disabled} onClick={() => onPick(o.data)}>{o.label}</DialogButton>
    ))}
  </Grid>
);

/** Splits a long list into pages, so nothing needs a long scroll. */
export function Pages({ per, start = 0, children }: { per: number; start?: number; children: ReactNode }) {
  const items = Children.toArray(children);
  const [wanted, setPage] = useState(Math.floor(Math.max(0, start) / per));
  const last = Math.max(0, Math.ceil(items.length / per) - 1);
  const page = Math.min(wanted, last);
  return (
    <>
      {items.slice(page * per, (page + 1) * per)}
      {last > 0 && (
        <Focusable className="dc-line dc-pager" flow-children="row">
          <DialogButton className="dc-plain" aria-label="Previous page" onClick={() => setPage(page ? page - 1 : last)}>‹</DialogButton>
          <div>{page + 1} of {last + 1}</div>
          <DialogButton className="dc-plain" aria-label="Next page" onClick={() => setPage(page < last ? page + 1 : 0)}>›</DialogButton>
        </Focusable>
      )}
    </>
  );
}

/** One level down from a tab. B or the arrow goes back instead of closing the plugin. */
export function Detail({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = body.current;
    if (!el || el.contains(el.ownerDocument.activeElement)) return; // a cell already took focus back
    // Start on the current choice, else on the first setting. Plain action buttons are never preselected.
    const first = ["button.dc-plain.dc-on", "button.dc-cell", "button"].map((q) => el.querySelector<HTMLElement>(`${q}:not(:disabled)`)).find(Boolean);
    first?.focus();
  }, []);
  // A button can vanish or switch off once it has done its job. Keep focus here, or B would close the plugin.
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const el = body.current;
    if (!el || !last.current || (last.current.isConnected && !last.current.matches(":disabled"))) return;
    last.current = null;
    const now = el.ownerDocument.activeElement;
    if (!now || !el.contains(now) || now.matches(":disabled")) el.querySelector<HTMLElement>("button")?.focus();
  });
  return (
    <Focusable onCancelActionDescription="Back" onCancelButton={(e) => { e.preventDefault(); e.stopPropagation(); onBack(); }}>
      <div ref={body} onFocus={(e) => { last.current = e.target; }} onClickCapture={(e) => { last.current = e.target as Element; }}>
        <div className="dc-head">
          <DialogButton className="dc-back" aria-label="Back" onClick={onBack}>‹</DialogButton>
          <b>{title}</b>
        </div>
        {children}
      </div>
    </Focusable>
  );
}

/** A screen of choices that returns as soon as one is picked. */
export const Pick = (props: { title: string; hint?: string; options: Choice[]; value: any; cols?: number; onPick: (value: any) => void; onBack: () => void }) => (
  <Detail title={props.title} onBack={props.onBack}>
    {props.hint && <Note>{props.hint}</Note>}
    <Choices options={props.options} value={props.value} cols={props.cols} onPick={(v) => { props.onPick(v); props.onBack(); }} />
  </Detail>
);

export const LEAVE = "Steam decides";
export const triState: Choice[] = [{ data: null, label: LEAVE }, { data: true, label: "On" }, { data: false, label: "Off" }];
export const choiceLabel = (options: Choice[], value: any) => options.find((o) => o.data === value)?.label ?? LEAVE;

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
      <Focusable flow-children="row" style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <DialogButton disabled={!name.trim()} onClick={save}>Save</DialogButton>
        <DialogButton onClick={closeModal}>Cancel</DialogButton>
      </Focusable>
    </ModalRoot>
  );
}
export const askName = (title: string, initial: string, onSave: (name: string) => void) =>
  showModal(<NameModal title={title} initial={initial} onSave={onSave} />);

export const reasonText: Record<Reason, string> = {
  default: "Your default",
  game: "Set for this game",
  docked: "On a TV or monitor",
  charger: "On charger",
  low_battery: "Battery is low",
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
const W = 276, H = 112, L = 24, R = 8, T = 8, B = 18, TOP = 7300;
const x = (temp: number) => L + ((temp - 40) / 55) * (W - L - R);
const y = (rpm: number) => T + (1 - rpm / TOP) * (H - T - B);

export function FanGraph({ points, temp, rpm, selected, onSelect, onEdit }: {
  points: Points; temp: number | null; rpm: number | null; selected: number;
  onSelect: (index: number) => void; onEdit: (index: number, rpm: number) => void;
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
  // The last point is always full speed, so it can't be picked.
  const editable = points.slice(0, -1);
  const line = [[40, points[0][1]], ...points, [95, TOP]].map(([t, r]) => `${x(t)},${y(r)}`).join(" ");
  return (
    <svg className="dc-graph" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Fan curve"
      onPointerDown={(e) => {
        const { px, py } = at(e);
        const nearest = editable.reduce((best, p, i) => (Math.abs(x(p[0]) - px) < Math.abs(x(points[best][0]) - px) ? i : best), 0);
        e.currentTarget.setPointerCapture(e.pointerId);
        setHeld(nearest);
        onSelect(nearest);
        edit(nearest, py);
      }}
      onPointerMove={(e) => held !== null && edit(held, at(e).py)}
      onPointerUp={() => setHeld(null)} onPointerCancel={() => setHeld(null)}>
      {[0, 2000, 4000, 6000].map((r) => (
        <g key={r}>
          <line x1={L} x2={W - R} y1={y(r)} y2={y(r)} stroke="rgba(255,255,255,.14)" />
          <text x={L - 5} y={y(r) + 4} fontSize="11" fill="#c7d0d9" textAnchor="end">{r ? `${r / 1000}k` : 0}</text>
        </g>
      ))}
      {[45, 55, 65, 75, 85].map((t) => (
        <text key={t} x={x(t)} y={H - 4} fontSize="11" fill="#c7d0d9" textAnchor="middle">{t}°</text>
      ))}
      <polyline points={line} fill="none" stroke="#4db2ff" strokeWidth="2.5" strokeLinejoin="round" />
      {points.map(([t, r], i) => <circle key={t} cx={x(t)} cy={y(r)} r={selected === i ? 7 : 4} fill={selected === i ? "#fff" : "#4db2ff"} stroke="#0e141b" strokeWidth="1.5" />)}
      {temp !== null && temp >= 40 && temp <= 95 && (
        <g>
          <line x1={x(temp)} x2={x(temp)} y1={T} y2={H - B} stroke="#ffd479" strokeDasharray="3 3" />
          {rpm !== null && <circle cx={x(temp)} cy={y(Math.min(TOP, rpm))} r="4" fill="#ffd479" />}
        </g>
      )}
    </svg>
  );
}
