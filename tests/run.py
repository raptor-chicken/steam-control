"""Run every backend test, spread over a few processes. Each test uses its own temp folder."""
import os
import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def names(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from names(item)
        else:
            yield item.id()


if __name__ == "__main__":
    found = list(names(unittest.defaultTestLoader.discover(str(HERE))))
    slow = [n for n in found if ".Playtime." in n or ".Soak." in n]
    rest = [n for n in found if n not in slow]
    jobs = [slow[i::4] for i in range(4)] + [rest[i::2] for i in range(2)]

    def job(tests):
        return subprocess.run([sys.executable, "-B", "-m", "unittest", *tests], cwd=HERE, capture_output=True, text=True)

    with ThreadPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        results = list(pool.map(job, jobs))
    failed = [r for r in results if r.returncode]
    for r in failed:
        print(r.stderr[-6000:])
    print(f"{len(found)} tests, {'FAILED' if failed else 'all passed'}")
    sys.exit(bool(failed))
