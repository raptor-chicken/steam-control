import { useQuickAccessVisible } from "@decky/api";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, attempt, type State, type Telemetry } from "./api";

// The Quick Access panel unmounts whenever it closes, so state lives outside React.
let state: State | null = null;
const listeners = new Set<() => void>();

export function setState(next: State | null) {
  if (!next) return;
  state = next;
  listeners.forEach((fn) => fn());
}

export async function update(work: Promise<State>) {
  setState(await attempt(work));
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** Runs on every change, also while the panel is closed. */
export const watchState = (fn: (state: State) => void) => subscribe(() => state && fn(state));
export const useAppState = () => useSyncExternalStore(subscribe, () => state);

/** Live readings, polled only while the panel is really on screen. */
export function useTelemetry(): Telemetry | null {
  const visible = useQuickAccessVisible();
  const [data, setData] = useState<Telemetry | null>(null);
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      try {
        const next = await api.getTelemetry();
        if (stopped) return;
        setData(next);
        // Something changed in the background, such as the profile or the sleep report: refresh the rest too.
        const sleeps = state?.config.sleeps;
        if (state && (next.active !== state.active || next.reason !== state.reason || !next.playtime !== !state.playtime
          || next.last_sleep !== (sleeps?.[sleeps.length - 1]?.end ?? null))) setState(await api.getState());
      } catch (e) {
        console.error("[Deck Command] telemetry", e);
      }
      if (!stopped) timer = setTimeout(poll, 1500);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [visible]);
  return data;
}

/** A slider value that moves at once and saves after the user pauses. */
export function useDebounced<T>(saved: T, save: (value: T) => void, delay = 400): [T, (value: T) => void] {
  const [draft, setDraft] = useState<{ value: T } | null>(null);
  const pending = useRef<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latestSave = useRef(save);
  latestSave.current = save;
  const key = JSON.stringify(saved);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (pending.current) latestSave.current(pending.current.value);
    pending.current = null;
  }, []);
  // Drop the draft once the saved value changes, unless a newer edit is waiting.
  useEffect(() => {
    if (!pending.current) setDraft(null);
  }, [key]);
  useEffect(() => flush, [flush]);

  const change = useCallback((value: T) => {
    pending.current = { value };
    setDraft({ value });
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, delay);
  }, [delay, flush]);
  return [draft ? draft.value : saved, change];
}
