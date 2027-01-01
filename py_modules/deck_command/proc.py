"""Run system commands without inheriting Decky's bundled libraries."""
import asyncio
import os


async def run(*args, timeout=15):
    """Return (exit code, combined output). Never raises for a failing command."""
    # Decky is a PyInstaller bundle: its LD_LIBRARY_PATH breaks system binaries.
    env = {k: v for k, v in os.environ.items() if k not in ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONPATH", "PYTHONHOME")}
    env["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    env["LC_ALL"] = "C.UTF-8"  # we read some of the output, so it must not be translated
    try:
        p = await asyncio.create_subprocess_exec(
            *args, env=env, stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    except OSError as e:
        return 127, str(e)
    try:
        out, _ = await asyncio.wait_for(p.communicate(), timeout)
    except asyncio.TimeoutError:
        p.kill()
        await p.wait()
        return 124, "timed out"
    return p.returncode, out.decode(errors="replace")
