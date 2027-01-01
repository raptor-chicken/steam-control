import hashlib
import io
import json
import os
import shutil
import tempfile
import unittest
import zipfile

import fake_deck  # noqa: F401  (adds py_modules to the path)
from deck_command.updates import ASSET, Updates, parse_version

REPO = "someone/deck-command"


def make_zip(version="1.2.0", name="Deck Command", extra=None):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        for path, text in {"plugin.json": json.dumps({"name": name}), "package.json": json.dumps({"version": version}),
                           "main.py": "", "dist/index.js": ""}.items():
            z.writestr(f"deck-command/{path}", text)
        if extra:
            z.writestr(extra, "x")
    return buffer.getvalue()


class FakeGitHub:
    """Answers like curl would."""
    def __init__(self, data, tag="v1.2.0", **asset):
        self.data, self.urls, self.fail = data, [], None
        self.release = {"tag_name": tag, "body": "- Faster", "assets": [{
            "name": ASSET, "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
            "browser_download_url": f"https://github.com/{REPO}/releases/download/{tag}/{ASSET}", **asset}]}

    async def __call__(self, *args, **_):
        assert args[0] == "curl"
        self.urls.append(args[-1])
        if self.fail:
            return self.fail
        if "-o" in args:
            with open(args[args.index("-o") + 1], "wb") as f:
                f.write(self.data)
            return 0, ""
        return 0, json.dumps(self.release)


class UpdateTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def updates(self, github, version="1.1.0", repo=REPO):
        with open(os.path.join(self.tmp, "package.json"), "w") as f:
            json.dump({"version": version, "updateRepo": repo}, f)
        return Updates(self.tmp, os.path.join(self.tmp, "data"), github)

    async def test_finds_downloads_and_hands_over(self):
        github = FakeGitHub(make_zip())
        u = self.updates(github)
        await u.check(1)
        self.assertEqual((u.view()["version"], u.view()["notes"]), ("1.2.0", "- Faster"))
        got = await u.prepare()
        self.assertEqual(got["artifact"], f"file://{u.file}")
        with open(u.file, "rb") as f:
            self.assertEqual(hashlib.sha256(f.read()).hexdigest(), got["hash"])
        self.assertEqual(github.urls[0], f"https://api.github.com/repos/{REPO}/releases/latest")

    async def test_same_or_older_version_is_not_an_update(self):
        for current in ("1.2.0", "1.10.0", "2.0.0"):
            u = self.updates(FakeGitHub(make_zip()), current)
            await u.check(1)
            self.assertIsNone(u.view()["version"], current)
            with self.assertRaises(ValueError):
                await u.prepare()

    async def test_bad_downloads_are_refused_and_removed(self):
        cases = {"damaged": (b"junk", make_zip()), "valid plugin": (None, b"not a zip"),
                 "expected plugin": (None, make_zip(name="Other"))}
        for message, (served, real) in cases.items():
            github = FakeGitHub(real)
            u = self.updates(github)
            await u.check(1)
            github.data = served or real
            with self.assertRaisesRegex(ValueError, message):
                await u.prepare()
            self.assertFalse(os.path.exists(u.file))
        for data in (make_zip(version="1.1.0"), make_zip(extra="../evil"), make_zip(extra="other-plugin/main.py")):
            u = self.updates(FakeGitHub(data))
            await u.check(1)
            with self.assertRaisesRegex(ValueError, "expected plugin"):
                await u.prepare()

    async def test_suspicious_releases_are_refused(self):
        for asset in ({"digest": None}, {"name": "other.zip"}, {"browser_download_url": "https://evil.example/deck-command.zip"},
                      {"browser_download_url": "https://github.com/else/x/releases/download/v1.2.0/deck-command.zip"}):
            u = self.updates(FakeGitHub(make_zip(), **asset))
            with self.assertRaisesRegex(ValueError, "incomplete"):
                await u.check(1)
            self.assertIsNone(u.found)

    async def test_network_problems_are_explained(self):
        for fail, message in (((22, "curl: (22) The requested URL returned error: 404"), "No release"),
                              ((22, "curl: (22) The requested URL returned error: 403"), "busy"),
                              ((6, "curl: (6) Could not resolve host"), "internet"), ((0, "<html>"), "understand"),
                              ((0, "[]"), "understand")):
            github = FakeGitHub(make_zip())
            github.fail = fail
            u = self.updates(github)
            with self.assertRaisesRegex(ValueError, message):
                await u.check(1)
            self.assertFalse(u.view()["checked"])

    async def test_without_a_valid_repo_nothing_is_contacted(self):
        for repo in ("", None, "no-slash", "a/b/c", "a/b?x=1", "-o/etc x"):
            github = FakeGitHub(make_zip())
            u = self.updates(github, repo=repo)
            with self.assertRaises(ValueError):
                await u.check(1)
            self.assertEqual(github.urls, [])

    def test_versions(self):
        self.assertEqual(parse_version("v1.10.2"), (1, 10, 2))
        for bad in ("1.2", "v1.2.3-beta", "", None, "1.2.3.4"):
            self.assertIsNone(parse_version(bad))


if __name__ == "__main__":
    unittest.main()
