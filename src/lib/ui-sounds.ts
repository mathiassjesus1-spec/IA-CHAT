import { useSyncExternalStore } from "react";

/** Fork: short synthesized interface sounds. No audio files; nothing plays until the person has touched the page. */
export const UI_SOUNDS_KEY = "omb-ui-sounds";

export type UiSound = "send" | "done" | "ask" | "failed";

let sessionChoice: boolean | undefined;
const listeners = new Set<() => void>();

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readUiSounds(): boolean {
  if (sessionChoice !== undefined) return sessionChoice;
  try {
    return storage()?.getItem(UI_SOUNDS_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setUiSounds(enabled: boolean): void {
  sessionChoice = enabled;
  try {
    storage()?.setItem(UI_SOUNDS_KEY, enabled ? "1" : "0");
  } catch {
  }
  for (const listener of listeners) listener();
  if (enabled) playUiSound("done");
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUiSounds(): boolean {
  return useSyncExternalStore(subscribe, readUiSounds, readUiSounds);
}

/** Each sound as notes: frequency in Hz, start and length in seconds. */
export const UI_SOUND_NOTES: Record<UiSound, readonly (readonly [hz: number, at: number, length: number])[]> = {
  send: [[660, 0, 0.07], [880, 0.05, 0.09]],
  done: [[523.25, 0, 0.12], [659.25, 0.09, 0.12], [783.99, 0.18, 0.22]],
  ask: [[587.33, 0, 0.11], [587.33, 0.16, 0.16]],
  failed: [[392, 0, 0.14], [311.13, 0.12, 0.24]],
};

const PEAK = 0.06;
let context: AudioContext | undefined;

export function playUiSound(sound: UiSound): void {
  if (!readUiSounds()) return;
  try {
    const Engine = globalThis.AudioContext;
    if (!Engine || !globalThis.navigator?.userActivation?.hasBeenActive) return;
    context ??= new Engine();
    if (context.state === "suspended") void context.resume();
    const start = context.currentTime + 0.01;
    for (const [hz, at, length] of UI_SOUND_NOTES[sound]) {
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.type = "sine";
      tone.frequency.value = hz;
      level.gain.setValueAtTime(0, start + at);
      level.gain.linearRampToValueAtTime(PEAK, start + at + 0.012);
      level.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
      tone.connect(level).connect(context.destination);
      tone.start(start + at);
      tone.stop(start + at + length + 0.02);
    }
  } catch {
  }
}

/** The sound a notification arrives with. */
export function notificationSound(kind: string): UiSound {
  if (kind === "approval" || kind === "question" || kind === "sign-in") return "ask";
  if (kind.endsWith("failed")) return "failed";
  return "done";
}
