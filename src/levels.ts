// Remembers brightness and volume per game, and puts yours back when the game closes.
// Volume is kept per sound output, so a speaker level is never applied to headphones.
import type { Game } from "./api";

export interface Levels { brightness: number | null; volumes: Record<string, number> }
export interface Output { device: number; name: string; value: number }
export interface Io {
  setBrightness: (value: number) => void;
  setVolume: (device: number, value: number) => void;
  save: (game: Game, levels: Levels) => void;
  now: () => number;
  later: (fn: () => void, ms: number) => () => void;
}

const QUIET = 1000; // Steam reports our own changes back; don't mistake those for yours
const SAVE_AFTER = 2500;
const differs = (a: number | null | undefined, b: number) => a === null || a === undefined || Math.abs(a - b) > 0.015;

export class LevelKeeper {
  private brightness: number | null = null;
  private output: Output | null = null;
  private game: Game | null = null; // the running game, if it remembers its levels
  private levels: Levels = { brightness: null, volumes: {} };
  private yours: Levels = { brightness: null, volumes: {} };
  private quietUntil = 0;
  private cancelSave: (() => void) | null = null;

  private io: Io;

  constructor(io: Io) {
    this.io = io;
  }

  /** Call with the running game and its saved levels whenever either may have changed. */
  sync(game: Game | null, saved: Levels | undefined) {
    if ((saved && game ? game.appid : null) === (this.game?.appid ?? null)) return;
    this.leave();
    if (!game || !saved) return;
    this.game = game;
    this.levels = { brightness: saved.brightness, volumes: { ...saved.volumes } };
    if (this.brightness !== null) this.enterBrightness(this.brightness);
    if (this.output) this.enterOutput(this.output);
  }

  onBrightness(value: number) {
    const first = this.brightness === null;
    this.brightness = value;
    if (!this.game) return;
    if (first) this.enterBrightness(value);
    else if (this.io.now() >= this.quietUntil && differs(this.levels.brightness, value)) {
      this.levels.brightness = value;
      this.saveSoon();
    }
  }

  onOutput(output: Output) {
    const switched = this.output?.name !== output.name;
    this.output = output;
    if (!this.game) {
      if (switched) this.giveBackVolume(); // an output that was unplugged when its game closed
    } else if (switched) this.enterOutput(output);
    else if (this.io.now() >= this.quietUntil && differs(this.levels.volumes[output.name], output.value)) {
      this.levels.volumes[output.name] = output.value;
      this.saveSoon();
    }
  }

  /** The game closed, or the plugin is going away. */
  leave() {
    if (!this.game) return;
    if (this.cancelSave) this.save();
    this.game = null;
    const { brightness } = this.yours;
    if (brightness !== null && differs(this.brightness, brightness)) {
      this.io.setBrightness(brightness);
      this.brightness = brightness; // the next game may start before Steam reports it back
    }
    this.yours.brightness = null;
    this.giveBackVolume();
  }

  private giveBackVolume() {
    const out = this.output;
    if (!out || !(out.name in this.yours.volumes)) return;
    const value = this.yours.volumes[out.name];
    delete this.yours.volumes[out.name];
    if (!differs(out.value, value)) return;
    this.io.setVolume(out.device, value);
    out.value = value;
  }

  private enterBrightness(current: number) {
    this.yours.brightness = current;
    const wanted = this.levels.brightness;
    if (wanted === null) {
      this.levels.brightness = current;
      this.saveSoon();
    } else if (differs(current, wanted)) {
      this.quietUntil = this.io.now() + QUIET;
      this.io.setBrightness(wanted);
    }
  }

  private enterOutput(out: Output) {
    this.yours.volumes[out.name] ??= out.value;
    const wanted = this.levels.volumes[out.name];
    if (wanted === undefined) {
      this.levels.volumes[out.name] = out.value;
      this.saveSoon();
    } else if (differs(out.value, wanted)) {
      this.quietUntil = this.io.now() + QUIET;
      this.io.setVolume(out.device, wanted);
    }
  }

  private saveSoon() {
    this.cancelSave?.();
    this.cancelSave = this.io.later(() => this.save(), SAVE_AFTER);
  }

  private save() {
    this.cancelSave?.();
    this.cancelSave = null;
    if (this.game) this.io.save(this.game, { brightness: this.levels.brightness, volumes: { ...this.levels.volumes } });
  }
}
