import assert from "node:assert/strict";
import { test } from "node:test";
import { LevelKeeper, type Levels } from "../src/levels.ts";

const A = { appid: "1", name: "A" }, B = { appid: "2", name: "B" };
const speaker = (value: number) => ({ device: 7, name: "Speaker", value });
const phones = (value: number) => ({ device: 9, name: "Headphones", value });

/** A pretend Steam that reports every change back, like the real one. */
function setup(saved: Record<string, Levels> = {}) {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const steam = { brightness: 0.6, out: speaker(0.4), calls: [] as string[] };
  const keeper: LevelKeeper = new LevelKeeper({
    setBrightness: (v) => { steam.brightness = v; steam.calls.push(`b${v}`); keeper.onBrightness(v); },
    setVolume: (device, v) => {
      assert.equal(device, steam.out.device, "only ever the output in use");
      steam.out = { ...steam.out, value: v }; steam.calls.push(`v${v}`); keeper.onOutput({ ...steam.out });
    },
    save: (game, levels) => { saved[game.appid] = structuredClone(levels); },
    now: () => now,
    later: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
  });
  const wait = (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) { timers = timers.filter((x) => x !== t); t.fn(); }
  };
  const user = (b: number | null, v: number | null) => {
    if (b !== null) { steam.brightness = b; keeper.onBrightness(b); }
    if (v !== null) { steam.out = { ...steam.out, value: v }; keeper.onOutput({ ...steam.out }); }
  };
  const plug = (out: typeof steam.out) => { steam.out = out; keeper.onOutput({ ...out }); };
  const play = (game: typeof A | null) => keeper.sync(game, game ? saved[game.appid] : undefined);
  user(0.6, 0.4);
  return { steam, keeper, saved, wait, user, plug, play };
}

test("a game that remembers nothing is left alone", () => {
  const t = setup();
  t.play(A); t.user(0.9, 0.9); t.wait(5000); t.play(null);
  assert.deepEqual([t.steam.calls, t.saved], [[], {}]);
});

test("changes while playing are remembered and yours return afterwards", () => {
  const t = setup({ 1: { brightness: null, volumes: {} } });
  t.play(A); t.wait(1500);
  t.user(0.9, 0.2); t.wait(3000);
  assert.deepEqual(t.saved[1], { brightness: 0.9, volumes: { Speaker: 0.2 } });
  t.play(null);
  assert.deepEqual([t.steam.brightness, t.steam.out.value], [0.6, 0.4]);
  t.user(0.5, 0.5); t.wait(5000); t.play(A);
  assert.deepEqual([t.steam.brightness, t.steam.out.value], [0.9, 0.2]);
  t.play(null);
  assert.deepEqual([t.steam.brightness, t.steam.out.value], [0.5, 0.5]);
});

test("closing the game right after a change still saves it", () => {
  const t = setup({ 1: { brightness: 0.6, volumes: { Speaker: 0.4 } } });
  t.play(A); t.wait(1500); t.user(0.3, null); t.play(null);
  assert.equal(t.saved[1].brightness, 0.3);
  assert.equal(t.steam.brightness, 0.6);
});

test("switching straight from one game to another keeps your own levels", () => {
  const t = setup({ 1: { brightness: 0.9, volumes: { Speaker: 0.9 } }, 2: { brightness: 0.2, volumes: { Speaker: 0.1 } } });
  t.play(A); t.play(B);
  assert.deepEqual([t.steam.brightness, t.steam.out.value], [0.2, 0.1]);
  t.play(null); t.wait(5000);
  assert.deepEqual([t.steam.brightness, t.steam.out.value], [0.6, 0.4]);
  assert.deepEqual(t.saved[1], { brightness: 0.9, volumes: { Speaker: 0.9 } });
});

test("a speaker level is never applied to headphones", () => {
  const t = setup({ 1: { brightness: null, volumes: { Speaker: 1 } } });
  t.play(A); t.wait(1500);
  assert.equal(t.steam.out.value, 1);
  t.plug(phones(0.25)); t.wait(5000);
  assert.equal(t.steam.out.value, 0.25);
  assert.deepEqual(t.saved[1].volumes, { Speaker: 1, Headphones: 0.25 });
  t.play(null);
  assert.equal(t.steam.out.value, 0.25);
  t.plug(speaker(1)); // the speaker gets your level back once it is in use again
  assert.equal(t.steam.out.value, 0.4);
});

test("turning it off or unloading restores your levels once", () => {
  const t = setup({ 1: { brightness: 0.9, volumes: {} } });
  t.play(A);
  t.keeper.sync(A, undefined);
  assert.equal(t.steam.brightness, 0.6);
  t.keeper.leave(); t.keeper.leave();
  assert.equal(t.steam.calls.filter((c) => c === "b0.6").length, 1);
});

test("the plugin can start while a game is already running", () => {
  const saved = { 1: { brightness: 0.9, volumes: { Speaker: 0.2 } } };
  let set = 0;
  const keeper = new LevelKeeper({ setBrightness: () => set++, setVolume: () => set++, save: () => {}, now: () => 0, later: () => () => {} });
  keeper.sync(A, saved[1]); // before Steam reported anything
  assert.equal(set, 0);
  keeper.onBrightness(0.6); keeper.onOutput(speaker(0.4));
  assert.equal(set, 2);
});
