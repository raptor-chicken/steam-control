// Paste into the preview page's console: drives the real UI and checks the simulated Deck.
// Start from a fresh dev/server.py. Resolves to a list of results.
window.e2e = async () => {
  const out = [];
  const check = (name, got, want) => out.push(`${JSON.stringify(got) === JSON.stringify(want) ? "ok  " : "FAIL"} ${name}${JSON.stringify(got) === JSON.stringify(want) ? "" : ` got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const label = (text) => [...document.querySelectorAll(`[aria-label="${text}"]`)].pop();
  const press = async (text) => { [...document.querySelectorAll("button")].filter((b) => b.textContent === text).pop().click(); await wait(350); };
  const tab = async (name) => { document.querySelector(`.dc-tab[aria-label="${name}"]`).click(); await wait(350); };
  const input = (el, value, proto) => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event(proto === HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  const choose = async (name, option) => {
    const el = label(name);
    input(el, [...el.options].find((o) => o.textContent === option).value, HTMLSelectElement);
    await wait(400);
  };
  const slide = (name, value) => input(label(name), value, HTMLInputElement);
  const toggle = async (name) => { label(name).click(); await wait(400); };
  const tdp = async () => (await call("get_telemetry")).tdp;
  const state = () => call("get_state");

  await call("reset_settings");
  await tab("Home");
  await choose("Default profile", "Eco");
  check("choosing Eco limits power", await tdp(), 5);

  await tab("Power");
  await choose("Profile", "Eco");
  await press("New");
  input(label("Name"), "Flight", HTMLInputElement);
  await wait(50);
  await press("Save");
  check("new profile is created and selected", label("Profile").selectedOptions[0].textContent, "Flight");
  for (const v of [6, 7, 8, 9]) { slide("value", v); await wait(40); }
  await tab("Home"); // leave before the save delay ends
  await wait(300);
  check("a fast slider edit survives leaving the tab", (await state()).config.profiles.flight.tdp, 9);
  check("editing another profile leaves the active one alone", await tdp(), 5);

  await choose("Default profile", "Flight");
  runGame(1145360, "Hades");
  await wait(900);
  await toggle("Separate profile for this game");
  await choose("Profile for Hades", "Performance");
  check("game profile applies", [(await state()).active, await tdp()], ["performance", 15]);
  runGame(null);
  await wait(900);
  check("closing the game returns to the default", [(await state()).active, await tdp()], ["flight", 9]);
  runGame(1145360, "Hades");
  await wait(900);
  check("starting it again brings its profile back", (await state()).active, "performance");

  await tab("Games");
  await wait(500);
  check("running game cannot have files changed", [...document.querySelectorAll("button")].find((b) => b.textContent === "Reset Proton files").disabled, true);
  await toggle("Hide Steam Deck");
  await toggle("Write a Proton log");
  await toggle("Hide Steam Deck");
  check("launch options reach Steam", steamLog.filter((l) => l[0] === "SetAppLaunchOptions").pop(), ["SetAppLaunchOptions", 1145360, "PROTON_LOG=1 %command%"]);
  await choose("Proton version", "Proton Experimental");
  check("Proton version reaches Steam", steamLog.pop(), ["SpecifyCompatTool", 1145360, "proton_experimental"]);
  await choose("Game resolution", "960x600");
  check("resolution reaches Steam", steamLog.pop(), ["SetAppResolutionOverride", 1145360, "960x600"]);
  runGame(null);
  await wait(900);
  await press("Reset Proton files");
  check("reset asks first", (await call("game_storage", "1145360")).has_backup, false);
  await press("Reset");
  await wait(300);
  check("reset keeps a backup", await call("game_storage", "1145360").then((s) => [s.has_prefix, s.has_backup]), [false, true]);
  await press("Restore");
  await press("Restore");
  await wait(300);
  check("restore brings it back", await call("game_storage", "1145360").then((s) => [s.has_prefix, s.has_backup]), [true, false]);

  await tab("Home");
  await choose("Default profile", "Flight");
  await tab("Fan");
  await choose("Fan for Flight", "Quiet");
  await wait(500);
  check("curve takes over the fan", (await state()).fan.active, true);
  slide("At 65°C", 5000);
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
  slide("Stop charging at", 80);
  await wait(900);
  check("charge limit is set", (await state()).charge_limit, 80);
  slide("Make it last", 6);
  await wait(50);
  await press("Start");
  check("playtime target runs", (await state()).playtime.hours, 6);
  await press("Stop");
  check("stopping hands the limit back to the profile", await tdp(), 9);

  await call("sim", "sys/class/power_supply/BAT1/capacity", 10);
  await call("set_automation", { low_profile: "eco", low_percent: 20 });
  await wait(6500);
  await tab("Home");
  check("low battery switches profile", (await state()).reason, "low_battery");
  check("the panel notices by itself", document.body.textContent.includes("because the battery is low"), true);
  await call("sim", "sys/class/power_supply/BAT1/capacity", 80);

  await tab("System");
  await wait(600);
  await press("Clean up");
  await wait(500);
  check("leftovers are cleaned", (await call("storage_overview")).leftover_count, 0);
  await toggle("Wi-Fi power saving");
  check("Wi-Fi power saving turns off", (await call("system_info")).wifi_powersave, false);
  await toggle("Remote access (SSH)");
  check("SSH asks first", (await call("system_info")).ssh, false);
  await press("Cancel");
  await press("Shut down");
  check("shutdown asks first", steamLog.some((l) => l[0] === "ShutdownPC"), false);
  await press("Cancel");
  await press("Check for updates");
  await wait(300);
  check("a new version is offered", document.body.textContent.includes("Version 9.0.0 is ready"), true);
  await press("Update");
  await wait(600);
  const asked = steamLog.pop();
  check("Decky gets the verified local file", [asked[0], asked[1].startsWith("file://"), asked[2], asked[3], asked[4].length, asked[5]],
    ["utilities/install_plugin", true, "Deck Command", "9.0.0", 64, 2]);
  await toggle("Check every day");
  check("daily checks can be turned off", (await state()).config.updates.auto, false);
  await toggle("Turned on");
  const end = await state();
  check("off returns power and fan to SteamOS", [await tdp(), end.fan.active, end.active], [15, false, "steam"]);
  check("errors are shown, not swallowed", await call("save_profile", "steam", {}).catch((e) => e.message), "Steam default can't be edited");
  return out;
};
