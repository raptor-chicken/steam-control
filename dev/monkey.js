// Presses random buttons in the preview and reports anything that breaks. Resolves to a summary.
window.monkey = async (seconds = 20, seed = 1) => {
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const errors = new Set(), log = console.error;
  console.error = (...a) => { errors.add(a.map(String).join(" ").slice(0, 300)); log(...a); };
  const onError = (e) => errors.add(String(e.reason ?? e.message).slice(0, 300));
  addEventListener("error", onError); addEventListener("unhandledrejection", onError);
  let presses = 0, blank = 0;
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const dialog = document.querySelector("#modal button") && document.getElementById("modal");
    const scope = dialog || document.getElementById("root");
    for (const el of scope.querySelectorAll("input")) {
      if (random() > 0.3) continue;
      const text = el.type === "range" ? +el.min + random() * (el.max - el.min) : pick(["", "A", "Very long name ".repeat(5), "<b>x</b>", "日本"]);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const buttons = [...scope.querySelectorAll("button:not(:disabled)")];
    if (random() < 0.15 && !dialog) document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    else if (buttons.length) { const b = pick(buttons); b.focus(); b.click(); presses++; }
    if (random() < 0.05) runGame(...pick([[null], [1145360, "Hades"], [413150, "Stardew Valley"], [2789567361, "Shortcut"]]));
    if (random() < 0.05) setLevels(random(), random());
    if (random() < 0.05) plugOutput(pick([7, 9]));
    await new Promise((r) => setTimeout(r, 25));
    if (!document.querySelector(".dc-tab")) { blank++; break; }
  }
  runGame(null);
  console.error = log; removeEventListener("error", onError); removeEventListener("unhandledrejection", onError);
  return { presses, blank, errors: [...errors] };
};
