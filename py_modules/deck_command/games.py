"""Steam library storage: shader caches and Proton prefixes."""
import os
import re
import shutil
from pathlib import Path

from .config import clean_appid

BACKUP = ".deck-command-backup"
# Non-Steam shortcuts get generated IDs above this; they never have a manifest.
SHORTCUT_MIN = 1 << 31


def _size(path):
    total = 0
    for base, _, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(base, name)).st_blocks * 512
            except AttributeError:  # Windows, where only the tests run
                total += os.lstat(os.path.join(base, name)).st_size
            except OSError:
                pass
    return total


class Games:
    def __init__(self, home):
        self.steam = Path(home) / ".local/share/Steam/steamapps"

    def libraries(self):
        """(steamapps folders that are mounted now, every appid Steam lists in any library)."""
        try:
            text = (self.steam / "libraryfolders.vdf").read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        folders = [self.steam]
        for raw in re.findall(r'"path"\s+"([^"]+)"', text):
            folder = Path(raw.replace("\\\\", "\\")) / "steamapps"
            if folder.is_dir() and not any(os.path.realpath(folder) == os.path.realpath(f) for f in folders):
                folders.append(folder)
        # The "apps" block also covers libraries on an SD card that is not inserted.
        known = set(re.findall(r'^\s*"(\d+)"\s+"\d+"\s*$', text, re.M))
        return [f for f in folders if f.is_dir()], known

    def installed(self):
        """Installed Steam games by name, without Proton and the runtimes."""
        games = {}
        for lib in self.libraries()[0]:
            for manifest in lib.glob("appmanifest_*.acf"):
                try:
                    text = manifest.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                appid, name = re.search(r'"appid"\s+"(\d+)"', text), re.search(r'"name"\s+"([^"]*)"', text)
                if appid and name and not re.match(r"Proton |Steam Linux Runtime|Steamworks Common", name[1]):
                    games[appid[1]] = name[1]
        return [{"appid": a, "name": n} for a, n in sorted(games.items(), key=lambda g: g[1].lower())]

    def _find(self, kind, appid):
        """Folders for one game, refusing symlinks that lead out of the library."""
        appid = clean_appid(appid)
        found = []
        for lib in self.libraries()[0]:
            base = lib / kind
            target = base / appid
            if target.is_dir() and not target.is_symlink() and \
                    os.path.realpath(target) == os.path.join(os.path.realpath(base), appid):
                found.append(target)
        return found

    def storage(self, appid):
        prefixes = self._find("compatdata", appid)
        backups = [p for lib in self.libraries()[0] for p in [lib / "compatdata" / (clean_appid(appid) + BACKUP)]
                   if p.is_dir() and not p.is_symlink()]
        return {
            "shader": sum(map(_size, self._find("shadercache", appid))),
            "prefix": sum(map(_size, prefixes)),
            "backup": sum(map(_size, backups)),
            "has_prefix": bool(prefixes),
            "has_backup": bool(backups),
        }

    def clear_shaders(self, appid):
        for path in self._find("shadercache", appid):
            shutil.rmtree(path)

    def reset_prefix(self, appid):
        """Move the prefix aside so Proton builds a new one. Saves inside stay recoverable."""
        found = self._find("compatdata", appid)
        if not found:
            raise ValueError("This game has no Proton prefix yet")
        for path in found:
            backup = path.with_name(path.name + BACKUP)
            if backup.exists():
                raise ValueError("Restore or delete the existing backup first")
        for path in found:
            path.rename(path.with_name(path.name + BACKUP))

    def _backups(self, appid):
        appid = clean_appid(appid)
        found = [lib / "compatdata" / (appid + BACKUP) for lib in self.libraries()[0]]
        found = [p for p in found if p.is_dir() and not p.is_symlink()]
        if not found:
            raise ValueError("There is no backup for this game")
        return found

    def restore_prefix(self, appid):
        for backup in self._backups(appid):
            target = backup.with_name(backup.name[:-len(BACKUP)])
            aside = backup.with_name(backup.name + "-swap")
            if target.exists():
                # Swap, so the newer prefix becomes the backup instead of being lost.
                target.rename(aside)
            backup.rename(target)
            if aside.exists():
                aside.rename(backup)

    def delete_backup(self, appid):
        for path in self._backups(appid):
            shutil.rmtree(path)

    def _leftovers(self):
        """Shader caches of games that are in no library. Safe to delete: they get rebuilt."""
        folders, known = self.libraries()
        installed = set(known)
        for lib in folders:
            installed |= {m.group(1) for f in lib.glob("appmanifest_*.acf") if (m := re.search(r"_(\d+)\.acf$", f.name))}
        if not installed:
            return []  # the library could not be read, so nothing is provably left over
        return [d for lib in folders if (lib / "shadercache").is_dir() for d in (lib / "shadercache").iterdir()
                if d.is_dir() and not d.is_symlink() and d.name.isdigit()
                and 0 < int(d.name) < SHORTCUT_MIN and d.name not in installed]

    def overview(self):
        disks, seen = [], set()
        for lib in self.libraries()[0]:
            device = os.stat(lib).st_dev
            if device in seen:
                continue
            seen.add(device)
            usage = shutil.disk_usage(lib)
            disks.append({"name": "Internal storage" if lib == self.steam else "SD card / external",
                          "total": usage.total, "free": usage.free})
        leftovers = self._leftovers()
        return {"disks": disks, "leftover_count": len(leftovers), "leftover_bytes": sum(map(_size, leftovers))}

    def clean_leftovers(self):
        for path in self._leftovers():
            shutil.rmtree(path)
