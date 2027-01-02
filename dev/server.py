"""Preview on a PC: the built plugin and the real backend, on a simulated Steam Deck.

    npm run build && python dev/server.py      then open http://localhost:8377
"""
import asyncio
import hashlib
import io
import json
import logging
import math
import os
import shutil
import sys
import tempfile
import threading
import time
import types
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path[:0] = [str(ROOT), str(ROOT / "tests"), str(ROOT / "py_modules")]
logging.basicConfig(level=logging.INFO, format="%(message)s")

tmp = Path(tempfile.mkdtemp(prefix="dc-"))
events = []
repo = "someone/deck-command"
version = json.loads((ROOT / "package.json").read_text())["version"]
(tmp / "plugin").mkdir()
(tmp / "plugin/package.json").write_text(json.dumps({"version": version, "updateRepo": repo}))


async def emit(name, *args):
    events.append([name, *args])

sys.modules["decky"] = types.SimpleNamespace(
    DECKY_PLUGIN_SETTINGS_DIR=str(tmp / "settings"), DECKY_USER_HOME=str(tmp / "home"), DECKY_USER="deck",
    DECKY_PLUGIN_VERSION=version, DECKY_PLUGIN_DIR=str(tmp / "plugin"), DECKY_PLUGIN_RUNTIME_DIR=str(tmp / "data"),
    logger=logging.getLogger("deck-command"), emit=emit)

import main  # noqa: E402
from fake_deck import ACPI, AMD, BAT, EC, FakeDeck, FakeSystemd  # noqa: E402
import deck_command.engine as engine  # noqa: E402

deck, systemd = FakeDeck(tmp / "root", sys.argv[1] if len(sys.argv) > 1 else "Galileo"), FakeSystemd()
deck.put("proc/sys/kernel/osrelease", "6.11.11-valve")
deck.put("sys/class/drm/card0-eDP-1/status", "connected")
deck.put("sys/class/drm/card0-DP-1/status", "disconnected")
wifi = {"on": True}
commands = []  # everything the plugin ran, for the tests


def release_zip():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        for name, text in {"plugin.json": '{"name": "Deck Command"}', "package.json": '{"version": "9.0.0"}',
                           "main.py": "", "dist/index.js": ""}.items():
            z.writestr(f"deck-command/{name}", text)
    return buffer.getvalue()


release = release_zip()


async def fake_run(*args, **_):
    commands.append(" ".join(args))
    if args[0] == "nmcli":
        return 0, "connected" if "STATE" in args else "enabled"
    if args[0] == "runuser" or args[-1].startswith("nmcli") or args[-1] == "bluetooth.service":
        return 0, ""
    if args[0] == "curl":  # a pretend GitHub with version 9.0.0
        if "-o" in args:
            Path(args[args.index("-o") + 1]).write_bytes(release)
            return 0, ""
        return 0, json.dumps({"tag_name": "v9.0.0", "body": "- A pretend release", "assets": [{
            "name": "deck-command.zip", "digest": "sha256:" + hashlib.sha256(release).hexdigest(),
            "browser_download_url": f"https://github.com/{repo}/releases/download/v9.0.0/deck-command.zip"}]})
    if args[0] == "iw":
        if "set" in args:
            wifi["on"] = args[-1] == "on"
        return 0, "Interface wlan0" if args == ("iw", "dev") else f"Power save: {'on' if wifi['on'] else 'off'}"
    return await systemd(*args)

main.Hw, main.run, main.RUN_DIR = lambda: deck, fake_run, str(tmp / "run")
asleep = 0.0
engine.Clock.boot = lambda self: time.monotonic() + asleep


def sleep(minutes, percent):
    """Pretend the Deck slept this long and lost this much charge."""
    global asleep
    full = deck.read_int(f"{BAT}/charge_full")
    deck.put(f"{BAT}/charge_now", int(deck.read_int(f"{BAT}/charge_now") - full * percent / 100))
    asleep += minutes * 60

steamapps = tmp / "home/.local/share/Steam/steamapps"
for appid, name in {"1145360": "Hades", "1245620": "ELDEN RING", "413150": "Stardew Valley", "1": "Proton 9.0"}.items():
    for folder in (f"shadercache/{appid}", f"compatdata/{appid}/pfx"):
        (steamapps / folder).mkdir(parents=True)
        (steamapps / folder / "data").write_bytes(b"x" * 3_000_000)
    (steamapps / f"appmanifest_{appid}.acf").write_text(f'"AppState"\n{{\n "appid" "{appid}"\n "name" "{name}"\n}}')
(steamapps / "shadercache/99999").mkdir()
(steamapps / "shadercache/99999/data").write_bytes(b"x" * 2_000_000)


def simulate():
    """Heat, fan and battery that follow the power limit."""
    heat = 55.0
    while True:
        t = time.time()
        watts = min(deck.get_tdp() or 15, 11 + 3 * math.sin(t / 7))
        heat += (38 + watts * 2.9 - heat) * 0.1
        target = deck.read_int(f"{EC}/fan1_target") or 0
        values = {f"{AMD}/temp1_input": int(heat * 1000), f"{ACPI}/temp1_input": int(heat * 1000 - 1500),
                  f"{AMD}/power1_average": int(watts * 1e6), f"{EC}/fan1_input": target if target > 10 else int(heat * 55),
                  f"{BAT}/current_now": int((watts + 5) / 7.7 * 1e6),
                  # A game that needs about 9 W: less power keeps the GPU busier.
                  f"{AMD}/device/gpu_busy_percent": int(min(100, 62 * (15 / (deck.get_tdp() or 15)) ** 0.55 + 5 * math.sin(t / 5)))}
        for rel, value in values.items():
            try:
                deck.put(rel, value)
            except OSError:
                pass  # Windows can refuse while the backend reads the same file
        time.sleep(1)


loop = asyncio.new_event_loop()
threading.Thread(target=loop.run_forever, daemon=True).start()
threading.Thread(target=simulate, daemon=True).start()
plugin = main.Plugin()
asyncio.run_coroutine_threadsafe(plugin._main(), loop).result(10)
FILES = {"/": "dev/preview.html", "/index.js": "dist/index.js", "/e2e.js": "dev/e2e.js", "/monkey.js": "dev/monkey.js",
         "/react.js": "node_modules/react/umd/react.development.js",
         "/react-dom.js": "node_modules/react-dom/umd/react-dom.development.js"}


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body, kind):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.path = self.path.split("?")[0]
        if self.path == "/events":
            out, events[:] = json.dumps(events), []
            return self.reply(200, out.encode(), "application/json")
        file = FILES.get(self.path)
        if not file:
            return self.reply(404, b"", "text/plain")
        self.reply(200, (ROOT / file).read_bytes(), "text/html; charset=utf-8" if self.path == "/" else "text/javascript")

    def do_POST(self):
        args = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        name = self.path[1:]
        if name == "sim":  # let a test change the pretend hardware
            deck.put(*args)
            out = {"ok": True, "result": None}
        elif name == "sleep":
            sleep(*args)
            out = {"ok": True, "result": None}
        elif name == "commands":
            out = {"ok": True, "result": commands}
        else:
            try:
                assert not name.startswith("_")
                if name == "get_telemetry":  # the CPU counter of a real Deck moves between any two readings
                    ticks = time.time_ns() // 1000
                    deck.put("proc/stat", f"cpu {ticks * 35} 0 0 {ticks * 65} 0 0 0 0")
                result = asyncio.run_coroutine_threadsafe(getattr(plugin, name)(*args), loop).result(30)
                out = {"ok": True, "result": result}
            except Exception as e:
                out = {"ok": False, "error": str(e)}
        self.reply(200, json.dumps(out).encode(), "application/json")

    def log_message(self, *_):
        pass


print("Preview: http://localhost:8377", flush=True)
try:
    ThreadingHTTPServer(("127.0.0.1", 8377), Handler).serve_forever()
finally:
    asyncio.run_coroutine_threadsafe(plugin._unload(), loop).result(10)
    shutil.rmtree(tmp, ignore_errors=True)
