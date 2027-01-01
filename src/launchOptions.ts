// Edits Steam launch options without disturbing anything the user typed themselves.

export interface LaunchToggle {
  id: string;
  label: string;
  description: string;
  env?: [name: string, value: string];
  arg?: string;
}

export const LAUNCH_TOGGLES: LaunchToggle[] = [
  { id: "hide-deck", label: "Hide Steam Deck", description: "Unlocks settings some games hide or lock on Deck", env: ["SteamDeck", "0"] },
  { id: "wined3d", label: "OpenGL renderer", description: "Try this if an old DirectX game shows a black screen", env: ["PROTON_USE_WINED3D", "1"] },
  { id: "dx11", label: "Ask for DirectX 11", description: "Can fix stutter in games that support -dx11", arg: "-dx11" },
  { id: "laa", label: "More memory for 32-bit games", description: "Helps older, heavily modded games", env: ["PROTON_FORCE_LARGE_ADDRESS_AWARE", "1"] },
  { id: "no-fsync", label: "Turn off fsync", description: "Try this if a game freezes at random", env: ["PROTON_NO_FSYNC", "1"] },
  { id: "no-esync", label: "Turn off esync", description: "Use together with fsync off", env: ["PROTON_NO_ESYNC", "1"] },
  { id: "log", label: "Write a Proton log", description: "Saves steam-<game id>.log in your home folder", env: ["PROTON_LOG", "1"] },
];

const COMMAND = "%command%";
const split = (text: string): string[] => text.match(/(?:[^\s"']+|"[^"]*"|'[^']*'|["'])+/g) ?? [];

function parts(text: string): { before: string[]; after: string[] } {
  const tokens = split(text);
  const at = tokens.indexOf(COMMAND);
  // Without %command%, Steam passes everything to the game as arguments.
  return at < 0 ? { before: [], after: tokens } : { before: tokens.slice(0, at), after: tokens.slice(at + 1) };
}

export function isOn(text: string, toggle: LaunchToggle): boolean {
  const { before, after } = parts(text);
  return toggle.env ? before.includes(toggle.env.join("=")) : after.includes(toggle.arg!);
}

export function setToggle(text: string, toggle: LaunchToggle, on: boolean): string {
  let { before, after } = parts(text);
  if (toggle.env) {
    const [name, value] = toggle.env;
    before = before.filter((t) => !t.startsWith(`${name}=`));
    if (on) before.unshift(`${name}=${value}`);
  } else {
    after = after.filter((t) => t !== toggle.arg);
    if (on) after.push(toggle.arg!);
  }
  if (!before.length) return after.join(" ");
  return [...before, COMMAND, ...after].join(" ");
}
