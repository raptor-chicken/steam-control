# Deck Command

A control center for the Steam Deck (LCD and OLED) in Decky Loader, inspired by
[Armada Control](https://armadaos.dev/using-armada/armada-control/). It is original code for Deck hardware.

![The six tabs of Deck Command](docs/screens.png)

*Screenshots from the PC preview, with simulated readings.*

Every screen fits the Quick Access panel, so there is next to no scrolling: press a tile to open that setting, and **B** to go back.

It changes nothing until you choose a profile, and turning it off gives every setting back to Steam.

## Install

1. Install [Decky Loader](https://decky.xyz) on the Deck.
2. In desktop mode, download [deck-command.zip](https://github.com/raptor-chicken/steam-control/releases/latest/download/deck-command.zip). Don't unzip it.
3. Back in gaming mode, open the Decky menu, press the gear, and turn on **Developer mode** under General.
4. Under **Developer**, choose **Install Plugin from ZIP File** and pick the zip.

## Updates

See [what's new](CHANGELOG.md). Installed from a GitHub release, Deck Command looks for a new version every day (you can turn that off) and when you
press **Check for updates** under System > Updates. The System tab turns yellow when one is ready. It downloads the zip, checks it against GitHub's SHA-256, and only then
opens Decky's install prompt. Profiles and fan curves are kept.

To publish a version: raise `version` in `package.json` (`npm version 1.4.0 --no-git-tag-version`), add a section for it
to `CHANGELOG.md`, and push to `main`. GitHub tests it, builds the zip and creates the release. The repository must be public.

Anyone who can push to the repository can run code on your Deck as root, so protect that account with two-factor login.

## Tabs

| Tab | What it does |
| --- | --- |
| Home | Pick a profile, with a line on what each is for, give the running game its own, live readings |
| Power | Profiles: power limit (3-15 W), GPU range, CPU cap, boost, SMT, energy preference, governor, fan curve, Wi-Fi kept awake. Auto power. Automatic switching on a TV or monitor, charger or low battery |
| Fan | Draw fan curves by touch or slider, with the live fan speed on the graph |
| Battery | Health, sleep report, charge limit, playtime target, and the real power use of each game |
| Games | Own profile, brightness and volume, Proton version, resolution, launch option switches, shader cache, Proton file reset with backup |
| System | Brightness, volume and power light, power menu, updates, restarting sound, Wi-Fi or Bluetooth, Wi-Fi power saving, SSH, storage clean-up |

Which profile wins: low battery, then the game's own, then TV or monitor, then charger, then your default.

### Built-in profiles

| Profile | For | LCD | OLED | Also |
| --- | --- | --- | --- | --- |
| Eco | 2D and light indie games | 5 W | 6 W | GPU up to 800 MHz, boost off |
| Balanced | Most games | 10 W | 11 W | |
| Performance | Demanding 3D games | 15 W | 15 W | Boost on, processor set to go for speed |
| Streaming | Moonlight, Steam Link, video | 5 W | 6 W | GPU up to 800 MHz, boost off, Wi-Fi kept awake |
| Emulation | Emulators | 12 W | 13 W | GPU up to 1200 MHz, boost on |
| Auto power | Finds the lowest limit each game needs | up to 15 W | up to 15 W | |

These are starting points based on what owners report, not lab results, so adjust them to your games. Everything a profile
doesn't set stays with Steam. Home describes the profile you highlight. Open Power > Editing > About
to see what its settings do, how long a full charge lasted with it on your own Deck, and to reset it or bring back deleted ones.

**Is it really doing something?** Every setting is read back from the hardware after it is written. For the profile in use, the About
page marks each one: a check means the Deck confirms it, a cross says why not (no such control, refused, or changed by something else).
It also shows what the chip uses next to its limit. A power limit only makes a difference in games that want more than it allows. Performance is
close to stock, because 15 W and boost are already the default: it lifts lower limits set in Steam and tells the processor to go for speed.

**Sleep report:** after a sleep on battery of 20 minutes or more, the Battery tab shows what it used. There is no official
figure, so the verdict follows what owners report: up to 1% per hour is normal and 2% or more is high. Sleeps with
the charger connected before or after are left out, because their drain can't be known.

**Auto power:** choose the Auto power profile, or set any profile's power limit to Auto. While a game runs, it looks at how
busy the GPU and the busiest CPU thread are, lowers the limit step by step while there is room, and raises it within seconds
when the game needs more. Set a frame limit in Steam too: a game without one always takes everything it can get. If a
sensor can't be read, it goes back to the profile's full limit.

**Brightness and volume per game:** turn on "Remember for this game" under Games > Screen and sound. Each sound output has
its own level, so a speaker volume is never used for headphones. With Steam's automatic brightness on, the brightness will still drift.

**Playtime target:** choose "make it last 3 hours" and the power limit follows the measured battery drain.

## Safety

- Limits match Valve's: 3-15 W and 200-1600 MHz. There is no overclocking.
- Original values are remembered before the first change and put back when you turn the plugin off, update it or remove it.
- Fan curves have minimum speeds from 75 °C, full speed at 90 °C, and respect the SSD temperature.
- While a curve runs, a separate watchdog hands the fan back to SteamOS if the plugin crashes or hangs (after about 30 seconds). A reboot always does.

## Good to know

- **Use one tool per setting.** PowerTools, SimpleDeckyTDP, Fantastic and similar plugins write to the same controls.
- With "Hold my settings" on, Steam's own TDP and GPU sliders are overridden while a profile sets those values.
- Proton version, resolution and launch options use Steam's undocumented client API, so a Steam update can break them.

## Develop

```
npm install
npm run build && npm run package   # out/deck-command.zip
npm test                           # everything but the screens, on a simulated Deck, with random failing hardware
sh tests/guard.sh                  # the fan watchdog script
python dev/server.py               # preview in a browser at http://localhost:8377; dev/e2e.js and dev/monkey.js test it
```

Logs on the Deck: `~/homebrew/logs/deck-command/`. Settings: `~/homebrew/settings/deck-command/settings.json`.
