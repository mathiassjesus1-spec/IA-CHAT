// "Nome + on" on this device: "Chat on" opens Chat on, "<bot> on" calls that bot. Vosk (vosk-browser) runs in a worker,
// restricted to the call phrases plus "[unk]", so it can only return a phrase from the list or nothing. Lessons from
// ChatGroup's escuta-vosk.js, where the same model held 1.4 GB all day:
// - Off by default, per device. Off means nothing: no microphone, no worker, no model in memory.
// - Only short sounds reach Vosk (a call phrase is under 3.5 s); long talk, music and game audio never do.
// - The worker ends after a few idle minutes and is swapped for a fresh one after a number of clips, because WebAssembly
//   memory grows with use and never shrinks. Never during a call, never right after a hit.
// - A hit needs the whole clip to be exactly one phrase: nothing before, nothing after, no [unk].
// - During a bot call or Chat on, the call owns the microphone: this lets go of the microphone and the model.
import { useSyncExternalStore } from "react";
import type { Model } from "vosk-browser";

export type WakeStatus = "off" | "loading" | "listening" | "resting" | "failed";

export interface WakeView {
  enabled: boolean;
  status: WakeStatus;
  /** The last phrase recognised, for the indicator. */
  heard: string;
  notice: string | null;
}

export interface WakeBot {
  id: string;
  name: string;
  threadId: string;
}

export type WakeHit = { kind: "chat" } | { kind: "bot"; botId: string; threadId: string };

const ENABLED_KEY = "omb-voice-wake";
const SAMPLE_RATE = 16_000;
const CHUNK = 1024; // 64 ms at 16 kHz
const PREROLL_CHUNKS = 5;
const MIN_SPEECH_MS = 300;
const MAX_CLIP_MS = 3_500;
const END_SILENCE_MS = 450;
const IDLE_UNLOAD_MS = 3 * 60_000;
const SWAP_AFTER_CLIPS = 30;
const HIT_COOLDOWN_MS = 4_000;

/** The ways to say "on" the model knows. "um" and "ão" stay out: noise turns into them. */
export const ON_WORDS = ["on", "om"] as const;

/** Bot names (lower case, no accents) written by sound with words the Portuguese model knows. */
export const BY_SOUND: Record<string, string[]> = {
  chat: ["chat", "chet", "che", "chá", "xá", "chato"],
  "chief boss": ["chefe boss"],
  rlab: ["erre lábio", "erre la bi", "rela bi", "erre lábia", "erre lapa", "erre lava", "erre lambe"],
  dlab: ["dê lábio", "de la bi", "dê la bi", "dé lábia", "dê lapa", "dê lava", "dé lambe"],
  fintec: ["fim tech", "fim teca"],
  zhuli: ["ju li", "julie"],
  reel: ["riu", "rio"],
  anun: ["a num", "anu num"],
  tecui: ["tech ui", "teca ui"],
  "ux tec": ["u xis tech", "xis tech"],
  noa: ["noa", "noah"],
  hunter: ["hunter"],
};

export function plainWakeName(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z ]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

export interface WakePhrase {
  phrase: string;
  hit: WakeHit;
}

/** Every phrase Vosk may return, for the bots there are now. */
export function wakePhrases(bots: readonly WakeBot[]): WakePhrase[] {
  const list: WakePhrase[] = [];
  const seen = new Set<string>();
  const add = (sound: string, hit: WakeHit) => {
    for (const on of ON_WORDS) {
      const phrase = `${sound} ${on}`;
      if (seen.has(phrase)) continue;
      seen.add(phrase);
      list.push({ phrase, hit });
    }
  };
  for (const sound of BY_SOUND.chat) add(sound, { kind: "chat" });
  for (const bot of bots) {
    const name = plainWakeName(bot.name);
    if (name.length < 2 || name.length > 30 || name === "chat") continue;
    for (const sound of BY_SOUND[name] ?? [name]) add(sound, { kind: "bot", botId: bot.id, threadId: bot.threadId });
  }
  return list.slice(0, 400);
}

/**
 * Measured with a spoken "Chat on" fed as the microphone: the small Portuguese model often returns only "chat" and drops
 * the "on" (ChatGroup's log showed the same). "Chat" alone, as the whole short clip, opens Chat on; a bot's name still
 * needs its "on", because a bot's call starts on a word that is common in talk.
 */
const CHAT_ALONE = new Set(["chat", "chet"]);

/**
 * How long a call phrase takes to say. Measured with spoken audio: the restricted model turns other talk into call
 * words ("tchau" came back "xá on", "vou abrir o chat agora mais tarde" came back "chat"), so a clip much shorter or
 * longer than "nome on" is not one, whatever the model returned.
 */
export const WAKE_MIN_MS = 560;
export const WAKE_MAX_MS = 2_000;

export function wakeLong(voicedMs: number): boolean {
  return voicedMs >= WAKE_MIN_MS && voicedMs <= WAKE_MAX_MS;
}

/** The hit only when everything Vosk heard in the clip is exactly one phrase: nothing before, nothing after. */
export function wakeMatch(texts: readonly string[], phrases: readonly WakePhrase[]): WakeHit | null {
  const said = texts.map((text) => text.trim()).filter(Boolean).join(" ");
  if (!said || said.includes("[unk]")) return null;
  if (CHAT_ALONE.has(said)) return { kind: "chat" };
  return phrases.find((entry) => entry.phrase === said)?.hit ?? null;
}

/** Cuts the microphone into short clips of speech by loudness; anything longer than a call phrase is dropped. */
export class SpeechClips {
  private floor = 0.01;
  private loud = 0;
  private quiet = 0;
  private started = false;
  private chunks: Float32Array[] = [];
  private tooLong = false;
  private voiced = 0;
  private voicedLevel = 0;

  /** `score`: how far the voice stood above this device's own background noise. The nearer device hears it higher. */
  constructor(private readonly onClip: (clip: Float32Array, score: number, voicedMs: number) => void, private readonly chunkMs = (CHUNK / SAMPLE_RATE) * 1000) {}

  push(chunk: Float32Array): void {
    let sum = 0;
    for (const value of chunk) sum += value * value;
    const level = Math.sqrt(sum / chunk.length);
    const threshold = Math.max(0.02, this.floor * 3);
    const speaking = level > threshold;
    if (!this.started) this.floor = level < this.floor ? this.floor * 0.8 + level * 0.2 : this.floor * 0.995 + level * 0.005;
    this.chunks.push(chunk);
    if (!this.started) {
      this.loud = speaking ? this.loud + 1 : 0;
      if (this.loud >= 2) {
        this.started = true;
        this.quiet = 0;
        this.voiced = this.loud;
        this.voicedLevel = level * this.loud;
        this.tooLong = false;
      } else if (this.chunks.length > PREROLL_CHUNKS) this.chunks.shift();
      return;
    }
    this.quiet = speaking ? 0 : this.quiet + 1;
    if (speaking) {
      this.voiced += 1;
      this.voicedLevel += level;
    }
    const length = this.chunks.length * this.chunkMs;
    if (length > MAX_CLIP_MS) {
      // Long talk is not a call phrase: drop it and wait for quiet before listening again.
      this.tooLong = true;
      this.chunks = this.chunks.slice(-PREROLL_CHUNKS);
    }
    if (this.quiet * this.chunkMs < END_SILENCE_MS) return;
    if (!this.tooLong && this.voiced * this.chunkMs >= MIN_SPEECH_MS) {
      const clip = new Float32Array(this.chunks.reduce((total, part) => total + part.length, 0));
      let at = 0;
      for (const part of this.chunks) {
        clip.set(part, at);
        at += part.length;
      }
      this.onClip(clip, this.voicedLevel / this.voiced / Math.max(this.floor, 0.001), this.voiced * this.chunkMs);
    }
    this.started = false;
    this.loud = 0;
    this.chunks = [];
  }
}

export interface WakeDeps {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  loadModel: () => Promise<Model>;
  now: () => number;
}

let deps: WakeDeps = {
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  loadModel: async () => {
    if (!modelUrl) {
      const { serverFetch } = await import("./relay-server");
      const response = await serverFetch("/api/live/wake-model", {});
      if (!response.ok) throw new Error(`wake model ${response.status}`);
      modelUrl = URL.createObjectURL(await response.blob());
    }
    const { createModel } = await import("vosk-browser");
    return createModel(modelUrl);
  },
  now: () => Date.now(),
};
let modelUrl: string | null = null;

export function configureWake(overrides: Partial<WakeDeps>): void {
  deps = { ...deps, ...overrides };
}

function savedEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === "1";
  } catch {
    return false;
  }
}

let view: WakeView = { enabled: savedEnabled(), status: "off", heard: "", notice: null };
const watchers = new Set<() => void>();
let bots: WakeBot[] = [];
let phrases: WakePhrase[] = [];
let busy = false;
let onHit: ((hit: WakeHit, score: number) => void) | null = null;
let generation = 0;
let microphone: MediaStream | null = null;
let context: AudioContext | null = null;
let model: Model | null = null;
let modelLoading: Promise<Model> | null = null;
let clipsSinceLoad = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let lastHit = 0;
let queue: Promise<void> = Promise.resolve();

function set(patch: Partial<WakeView>): void {
  view = { ...view, ...patch };
  for (const watcher of Array.from(watchers)) watcher();
}

export function wakeView(): WakeView {
  return view;
}

export function useWake(): WakeView {
  return useSyncExternalStore((watcher) => {
    watchers.add(watcher);
    return () => void watchers.delete(watcher);
  }, wakeView, wakeView);
}

export function setWakeEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(ENABLED_KEY, "1");
    else localStorage.removeItem(ENABLED_KEY);
  } catch {}
  set({ enabled, notice: null });
  void sync();
}

/** Called by the screen: the bots that can be called, whether a call owns the microphone, and what a hit does. */
export function updateWake(input: { bots: WakeBot[]; busy: boolean; onHit: (hit: WakeHit, score: number) => void }): void {
  onHit = input.onHit;
  const names = input.bots.map((bot) => `${bot.id}:${bot.name}:${bot.threadId}`).join("|");
  if (names !== bots.map((bot) => `${bot.id}:${bot.name}:${bot.threadId}`).join("|")) {
    bots = input.bots;
    phrases = wakePhrases(bots);
  }
  if (input.busy !== busy) {
    busy = input.busy;
    void sync();
  } else if (view.enabled && view.status === "off") void sync();
}

async function sync(): Promise<void> {
  if (!view.enabled) return stopAll("off");
  if (busy) return stopAll("resting");
  if (microphone) return;
  await listen();
}

async function listen(): Promise<void> {
  const mine = ++generation;
  set({ status: "listening", notice: null });
  try {
    const stream = await deps.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    if (mine !== generation) return void stream.getTracks().forEach((track) => track.stop());
    microphone = stream;
    const audio = new AudioContext({ sampleRate: SAMPLE_RATE });
    context = audio;
    const source = audio.createMediaStreamSource(stream);
    const processor = audio.createScriptProcessor(CHUNK, 1, 1);
    const clips = new SpeechClips((clip, score, voicedMs) => {
      if (mine === generation) queue = queue.then(() => recognize(clip, score, voicedMs, mine)).catch(() => undefined);
    }, (CHUNK / audio.sampleRate) * 1000);
    processor.onaudioprocess = (event) => {
      if (mine === generation) clips.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    source.connect(processor);
    // A muted gain keeps the processor running without playing the microphone back.
    const mute = audio.createGain();
    mute.gain.value = 0;
    processor.connect(mute).connect(audio.destination);
  } catch (error) {
    if (mine !== generation) return;
    stopAll("failed");
    const denied = error instanceof DOMException && error.name === "NotAllowedError";
    set({ notice: denied ? "mic" : "failed" });
  }
}

async function recognize(clip: Float32Array, score: number, voicedMs: number, mine: number): Promise<void> {
  if (mine !== generation || !phrases.length) return;
  if (deps.now() - lastHit < HIT_COOLDOWN_MS) return;
  const loaded = await ensureModel(mine);
  if (!loaded || mine !== generation) return;
  const texts = await new Promise<string[]>((resolve) => {
    const recognizer = new loaded.KaldiRecognizer(SAMPLE_RATE, JSON.stringify([...phrases.map((entry) => entry.phrase), "[unk]"]));
    const said: string[] = [];
    let settle: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      clearTimeout(cap);
      if (settle) clearTimeout(settle);
      try {
        recognizer.remove();
      } catch {}
      resolve(said);
    };
    const cap = setTimeout(done, 3_000);
    recognizer.on("result", (message) => {
      const text = (message as { result?: { text?: string } }).result?.text ?? "";
      if (text.trim()) said.push(text);
      if (settle) clearTimeout(settle);
      settle = setTimeout(done, 200);
    });
    recognizer.acceptWaveformFloat(clip, SAMPLE_RATE);
    recognizer.retrieveFinalResult();
  });
  if (mine !== generation) return;
  clipsSinceLoad += 1;
  // What it understood, shown under the button, so a miss can be seen.
  const said = texts.join(" ").replace(/\[unk\]/g, " ").replace(/\s+/g, " ").trim();
  if (said) set({ heard: said });
  const hit = wakeLong(voicedMs) ? wakeMatch(texts, phrases) : null;
  if (hit) {
    lastHit = deps.now();
    onHit?.(hit, score);
    restartIdle();
    return;
  }
  if (clipsSinceLoad >= SWAP_AFTER_CLIPS && !busy) unloadModel();
  restartIdle();
}

async function ensureModel(mine: number): Promise<Model | null> {
  if (model) return model;
  if (!modelLoading) {
    set({ status: "loading" });
    modelLoading = deps.loadModel();
  }
  try {
    const loaded = await modelLoading;
    if (mine !== generation) {
      loaded.terminate();
      return null;
    }
    model = loaded;
    clipsSinceLoad = 0;
    set({ status: "listening" });
    return loaded;
  } catch {
    modelLoading = null;
    if (mine === generation) {
      stopAll("failed");
      set({ notice: "model" });
    }
    return null;
  } finally {
    if (model) modelLoading = null;
  }
}

function restartIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(unloadModel, IDLE_UNLOAD_MS);
}

/** Ends the worker: its WebAssembly memory goes with it. The next clip loads a fresh one in a second or two. */
function unloadModel(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  try {
    model?.terminate();
  } catch {}
  model = null;
  modelLoading = null;
  clipsSinceLoad = 0;
}

function stopAll(status: WakeStatus): void {
  generation += 1;
  microphone?.getTracks().forEach((track) => track.stop());
  microphone = null;
  void context?.close().catch(() => undefined);
  context = null;
  unloadModel();
  if (status === "off" && modelUrl) {
    URL.revokeObjectURL(modelUrl);
    modelUrl = null;
  }
  set({ status });
}

export function resetWakeForTests(): void {
  stopAll("off");
  view = { enabled: false, status: "off", heard: "", notice: null };
  bots = [];
  phrases = [];
  busy = false;
  lastHit = 0;
  queue = Promise.resolve();
}
