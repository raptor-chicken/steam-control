"""Build out/deck-command.zip, ready for Decky's "Install plugin from ZIP".

On GitHub, GITHUB_REPOSITORY is set and stored in the zip: that is where the
installed plugin looks for updates.
"""
import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
files = [ROOT / n for n in ("main.py", "plugin.json", "package.json", "README.md", "LICENSE", "dist/index.js")]
files += sorted((ROOT / "py_modules").rglob("*.py"))
missing = [f.name for f in files if not f.is_file()]
if missing:
    raise SystemExit(f"Missing {', '.join(missing)}. Run npm run build first.")
repo = os.environ.get("GITHUB_REPOSITORY", "")
out = ROOT / "out" / "deck-command.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in files:
        data = f.read_bytes().replace(b"\r\n", b"\n")
        if f.name == "package.json" and repo:
            data = json.dumps({**json.loads(data), "updateRepo": repo}, indent=2).encode()
        z.writestr("deck-command/" + f.relative_to(ROOT).as_posix(), data)
print(f"{out} ({out.stat().st_size // 1024} KB, {len(files)} files, updates from {repo or 'nowhere'})")
