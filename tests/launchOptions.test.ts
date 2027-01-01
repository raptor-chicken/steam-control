import assert from "node:assert/strict";
import { test } from "node:test";
import { isOn, LAUNCH_TOGGLES, setToggle } from "../src/launchOptions.ts";

const toggle = (id: string) => LAUNCH_TOGGLES.find((t) => t.id === id)!;

test("every toggle turns on and off again cleanly", () => {
  for (const t of LAUNCH_TOGGLES) {
    for (const start of ["", "-novid", "mangohud %command% -novid", 'FOO="a b" %command%']) {
      const on = setToggle(start, t, true);
      assert.ok(isOn(on, t), `${t.id}: ${on}`);
      assert.equal(setToggle(on, t, true), on, "turning on twice changes nothing");
      assert.equal(setToggle(on, t, false), start);
    }
  }
});

test("plain arguments stay arguments when an env is added", () => {
  assert.equal(setToggle("-novid -w 1280", toggle("hide-deck"), true), "SteamDeck=0 %command% -novid -w 1280");
});

test("a conflicting value is replaced, not duplicated", () => {
  assert.equal(setToggle("SteamDeck=1 %command%", toggle("hide-deck"), true), "SteamDeck=0 %command%");
});

test("quoted text is never touched", () => {
  const text = `WINEDLLOVERRIDES="dinput8=n,b;  x=y" %command% -name 'PROTON_LOG=1 -dx11'`;
  assert.equal(isOn(text, toggle("log")), false);
  assert.equal(isOn(text, toggle("dx11")), false);
  assert.equal(setToggle(setToggle(text, toggle("log"), true), toggle("log"), false), text);
});

test("an unbalanced quote survives", () => {
  const on = setToggle(`%command% "oops`, toggle("log"), true);
  assert.equal(on, `PROTON_LOG=1 %command% "oops`);
});
