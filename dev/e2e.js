// Paste into the preview page's console: drives the real UI and checks the simulated Deck.
// Start from a fresh dev/server.py. Resolves to a list of results.
window.e2e = async () => {
  const out = window.e2eOut = []; // readable even if a step throws
  const check = (name, got, want) => out.push(`${JSON.stringify(got) === JSON.stringify(want) ? "ok  " : "FAIL"} ${name}${JSON.stringify(got) === JSON.stringify(want) ? "" : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const label = (text) => [...document.querySelectorAll(`[aria-label="${text}"]`)].pop();
  const button = (text) => [...document.querySelectorAll("button")].filter((b) => b.textContent === text).pop();
  const tap = (el) => { el.focus(); el.click(); }; // a real press moves focus first
  const press = async (text) => { tap(button(text)); await wait(350); };
  const tab = async (name) => { tap(document.querySelector(`.dc-tab[aria-label="${name}"]`)); await wait(350); };
  const open = async (name) => { tap(label(name)); await wait(250); };
  const value = (name) => label(name).querySelector("b").textContent;
  const back = async () => { document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await wait(150); };
  const input = (el, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const choose = async (name, option) => { await open(name); await press(option); };
  const slide = (name, to) => input(label(name), to);
  const toggle = async (name) => { tap(label(name)); await wait(400); };
  // Every screen has to fit the panel. This lists the ones that don't.
  const tall = [], seen = [];
  const fits = (name) => {
    const el = document.getElementById("scroll"), over = el.scrollHeight - el.clientHeight;
    seen.push(name);
    if (over > 0) tall.push(`${name} +${over}px`);
  };
  const tdp = async () => (await call("get_telemetry")).tdp;
  const state = () => call("get_state");

  await call("reset_settings");
  await call("sim", "sys/class/power_supply/BAT1/charge_full", 5252000); // 101% of its rated size
  await tab("Home");
  await press("Eco");
  check("choosing Eco limits power", await tdp(), 5);

  await tab("Power");
  fits("Power");
  await open("Editing, in use now");
  fits("Choose a profile");
  await press("New");
  input(label("Name"), "Flight");
  await wait(50);
  await press("Save");
  check("new profile is created and selected", value("Editing"), "Flight");
  await choose("GPU clock", "Set my own");
  fits("GPU clock");
  await press("Steam decides");
  await back();
  check("B returns to the tile it came from", document.activeElement.getAttribute("aria-label"), "GPU clock");
  for (const name of ["CPU speed cap", "CPU boost", "CPU threads (SMT)", "CPU energy", "CPU governor", "Fan curve"]) { await open(name); fits(name); await back(); }
  await open("Automatic switching");
  await choose("When battery is low", "Eco");
  fits("Automatic switching");
  await open("When plugged in");
  fits("When plugged in");
  await back();
  await choose("When battery is low", "Don't switch");
  await back();
  check("B goes up one level at a time", value("Editing"), "Flight");
  await open("Power limit");
  fits("Power limit");
  for (const v of [6, 7, 8, 9]) { slide("Limit", v); await wait(40); }
  await tab("Home"); // leave before the save delay ends
  await wait(300);
  check("a fast slider edit survives leaving the tab", (await state()).config.profiles.flight.tdp, 9);
  check("editing another profile leaves the active one alone", await tdp(), 5);

  await press("Flight");
  runGame(1145360, "Hades");
  await wait(900);
  await toggle("Only for this game");
  await press("Performance");
  fits("Home");
  check("game profile applies", [(await state()).active, await tdp()], ["performance", 15]);
  runGame(null);
  await wait(900);
  check("closing the game returns to the default", [(await state()).active, await tdp()], ["flight", 9]);
  runGame(1145360, "Hades");
  await wait(900);
  check("starting it again brings its profile back", (await state()).active, "performance");

  await tab("Games");
  await wait(500);
  fits("Games");
  for (const name of ["Power profile", "Proton version", "Resolution", "Game, running now"]) { await open(name); fits(name); await back(); }
  await open("Game files");
  fits("Game files");
  check("running game cannot have files changed", button("Reset Proton files").disabled, true);
  await back();
  await open("Quick fixes");
  fits("Quick fixes");
  await toggle("Hide Steam Deck");
  for (const page of [2, 3]) { await open("Next page"); fits(`Quick fixes, page ${page}`); }
  await toggle("Write a Proton log");
  await open("Next page"); // wraps to the first
  await toggle("Hide Steam Deck");
  check("launch options reach Steam", steamLog.filter((l) => l[0] === "SetAppLaunchOptions").pop(), ["SetAppLaunchOptions", 1145360, "PROTON_LOG=1 %command%"]);
  await back();
  await choose("Proton version", "Proton Experimental");
  check("Proton version reaches Steam", steamLog.pop(), ["SpecifyCompatTool", 1145360, "proton_experimental"]);
  await choose("Resolution", "960x600");
  check("resolution reaches Steam", steamLog.pop(), ["SetAppResolutionOverride", 1145360, "960x600"]);
  runGame(null);
  await wait(900);
  await open("Game files");
  await press("Reset Proton files");
  check("reset asks first", (await call("game_storage", "1145360")).has_backup, false);
  await press("Reset");
  await wait(300);
  check("reset keeps a backup", await call("game_storage", "1145360").then((s) => [s.has_prefix, s.has_backup]), [false, true]);
  fits("Game files with a backup");
  await press("Restore backup");
  await press("Restore");
  await wait(300);
  check("restore brings it back", await call("game_storage", "1145360").then((s) => [s.has_prefix, s.has_backup]), [true, false]);

  await tab("Home");
  await press("Flight");
  await tab("Fan");
  await choose("Fan for Flight", "Quiet");
  await wait(500);
  check("curve takes over the fan", (await state()).fan.active, true);
  fits("Fan");
  await open("Editing curve");
  fits("Choose a curve");
  await back();
  await press("65°");
  slide("Speed at 65°C", 5000);
  await wait(1100);
  check("raising a point lifts hotter ones", (await state()).config.curves.quiet.points.map((p) => p[1]), [0, 1500, 5000, 5000, 5000, 5000, 5500, 7300]);
  const graph = document.querySelector(".dc-graph"), box = graph.getBoundingClientRect();
  graph.setPointerCapture = () => {};
  const at = { bubbles: true, pointerId: 1, clientX: box.left + box.width * 0.80, clientY: box.bottom - 2 };
  graph.dispatchEvent(new PointerEvent("pointerdown", at));
  graph.dispatchEvent(new PointerEvent("pointerup", at));
  await wait(1100);
  check("dragging to zero stops at the safe floor", (await state()).config.curves.quiet.points.map((p) => p[1]), [0, 1500, 4500, 4500, 4500, 4500, 4500, 7300]);

  await tab("Battery");
  fits("Battery");
  check("a battery above its rated size reads 100%", document.body.textContent.includes("100%Battery health"), true);
  await open("Power use by game");
  fits("Power use by game");
  await back();
  await open("Stop charging at");
  fits("Charge limit");
  slide("Stop charging at", 80);
  await wait(900);
  await back();
  check("charge limit is set", (await state()).charge_limit, 80);
  await open("Playtime target");
  fits("Playtime target");
  slide("Make it last", 6);
  await wait(50);
  await press("Start");
  check("playtime target runs", (await state()).playtime.hours, 6);
  fits("Playtime target, running");
  await press("Stop");
  check("stopping hands the limit back to the profile", await tdp(), 9);

  await call("sim", "sys/class/power_supply/BAT1/capacity", 10);
  await call("set_automation", { low_profile: "eco", low_percent: 20 });
  await wait(6500);
  await tab("Home");
  check("low battery switches profile", (await state()).reason, "low_battery");
  check("the panel notices by itself", document.body.textContent.includes("Now Eco: battery is low"), true);
  await call("sim", "sys/class/power_supply/BAT1/capacity", 80);

  await tab("System");
  await wait(600);
  fits("System");
  await open("Screen and sound");
  fits("Screen and sound");
  await back();
  await open("Storage");
  fits("Storage");
  await press("Clean up");
  await wait(500);
  check("leftovers are cleaned", (await call("storage_overview")).leftover_count, 0);
  await back();
  await open("Network");
  fits("Network");
  await toggle("Wi-Fi power saving");
  check("Wi-Fi power saving turns off", (await call("system_info")).wifi_powersave, false);
  await toggle("Remote access (SSH)");
  check("SSH asks first", (await call("system_info")).ssh, false);
  await press("Cancel");
  await back();
  await open("Power menu");
  fits("Power menu");
  await press("Shut down");
  check("shutdown asks first", steamLog.some((l) => l[0] === "ShutdownPC"), false);
  await press("Cancel");
  await back();
  await open("Updates");
  await press("Check for updates");
  await wait(300);
  check("a new version is offered", document.body.textContent.includes("Version 9.0.0 is ready"), true);
  fits("Updates");
  await press("Update");
  await wait(600);
  const asked = steamLog.pop();
  check("Decky gets the verified local file", [asked[0], asked[1].startsWith("file://"), asked[2], asked[3], asked[4].length, asked[5]],
    ["utilities/install_plugin", true, "Deck Command", "9.0.0", 64, 2]);
  await toggle("Check every day");
  check("daily checks can be turned off", (await state()).config.updates.auto, false);
  await tab("Home");
  check("the System tab is marked while an update waits", label("System").textContent, "Update");
  await tab("System");
  await open("Deck Command");
  fits("About");
  await toggle("Turned on");
  const end = await state();
  check("off returns power and fan to SteamOS", [await tdp(), end.fan.active, end.active], [15, false, "steam"]);
  check("errors are shown, not swallowed", await call("save_profile", "steam", {}).catch((e) => e.message), "Steam default can't be edited");
  check(`all ${seen.length} screens fit without scrolling`, tall, []);
  return out;
};
