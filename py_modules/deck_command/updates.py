"""Finds, downloads and verifies new versions from this plugin's GitHub releases.

Decky deletes the installed plugin before it verifies a download. So we fetch and
check the zip ourselves first, and only give Decky a local file that is known good.
"""
import hashlib
import json
import os
import re
import zipfile

NAME, FOLDER, ASSET = "Deck Command", "deck-command", "deck-command.zip"
MAX_BYTES = 20_000_000


def parse_version(text):
    found = re.fullmatch(r"v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})", str(text or "").strip())
    return tuple(map(int, found.groups())) if found else None


class Updates:
    def __init__(self, plugin_dir, download_dir, run):
        self.run = run
        self.file = os.path.join(download_dir, "update.zip")
        try:
            with open(os.path.join(plugin_dir, "package.json"), encoding="utf-8") as f:
                package = json.load(f)
        except (OSError, ValueError):
            package = {}
        self.current = package.get("version", "0.0.0")
        # Written by package.py when GitHub builds a release.
        repo = str(package.get("updateRepo") or "")
        self.repo = repo if re.fullmatch(r"[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}", repo) else None
        self.found = None
        self.checked = None  # wall-clock time of the last successful check

    def view(self):
        return {"repo": self.repo, "current": self.current, "checked": self.checked is not None,
                "version": self.found and self.found["version"], "notes": self.found and self.found["notes"]}

    async def _curl(self, url, *extra, timeout):
        code, out = await self.run(
            "curl", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-time", str(timeout),
            "--max-filesize", str(MAX_BYTES), *extra, url, timeout=timeout + 5)
        if code == 0:
            return out
        if "error: 404" in out:
            raise ValueError("No release has been published yet")
        if "error: 403" in out or "error: 429" in out:
            raise ValueError("GitHub is busy. Try again in an hour")
        raise ValueError("Could not reach GitHub. Check your internet connection")

    async def check(self, now):
        if not self.repo:
            raise ValueError("This copy was not installed from a GitHub release, so it can't look for updates")
        out = await self._curl(f"https://api.github.com/repos/{self.repo}/releases/latest",
                               "-H", "Accept: application/vnd.github+json", timeout=20)
        try:
            release = json.loads(out)
            version = parse_version(release["tag_name"])
            asset = next((a for a in release["assets"] if a["name"] == ASSET), None)
            notes = str(release.get("body") or "").strip()[:600]
        except (ValueError, KeyError, TypeError):
            raise ValueError("GitHub sent an answer Deck Command doesn't understand") from None
        self.checked, self.found = now, None
        if not version or version <= (parse_version(self.current) or (0, 0, 0)):
            return
        digest = re.fullmatch(r"sha256:([0-9a-f]{64})", str(asset and asset.get("digest")))
        url = str(asset and asset.get("browser_download_url"))
        if not digest or not url.startswith(f"https://github.com/{self.repo}/releases/download/"):
            raise ValueError("The new release is incomplete. Try again later")
        self.found = {"version": ".".join(map(str, version)), "notes": notes, "url": url, "hash": digest[1]}

    def _verify(self, found):
        with open(self.file, "rb") as f:
            if hashlib.sha256(f.read()).hexdigest() != found["hash"]:
                raise ValueError("The download was damaged. Nothing was changed, so try again")
        try:
            with zipfile.ZipFile(self.file) as z:
                tops = {n.split("/")[0] for n in z.namelist()}
                plugin = json.loads(z.read(f"{FOLDER}/plugin.json"))
                package = json.loads(z.read(f"{FOLDER}/package.json"))
                complete = {f"{FOLDER}/main.py", f"{FOLDER}/dist/index.js"} <= set(z.namelist())
        except (zipfile.BadZipFile, KeyError, ValueError):
            raise ValueError("The release file is not a valid plugin. Nothing was changed") from None
        if tops != {FOLDER} or not complete or plugin.get("name") != NAME or package.get("version") != found["version"]:
            raise ValueError("The release file is not the expected plugin. Nothing was changed")

    async def prepare(self):
        """Download and verify. Returns what Decky's installer needs."""
        found = self.found
        if not found:
            raise ValueError("There is no update to install")
        os.makedirs(os.path.dirname(self.file), exist_ok=True)
        try:
            await self._curl(found["url"], "-o", self.file, timeout=120)
            self._verify(found)
        except (ValueError, OSError):
            self.clean()
            raise
        return {"artifact": f"file://{self.file}", "name": NAME, "version": found["version"], "hash": found["hash"]}

    def clean(self):
        try:
            os.remove(self.file)
        except OSError:
            pass
