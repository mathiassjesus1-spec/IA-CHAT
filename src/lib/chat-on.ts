// The page's side of Chat on (server/chat-on.ts): the microphone, OpenAI's audio and the captions. The server holds the
// key and the call's control; this page holds only the media. Pausing releases everything here and ends the
// connection to OpenAI, so a pause costs nothing; a result he asked to hear continues it on the device that started it.
import { useSyncExternalStore } from "react";
import type { ChatOnState, ServerFrame } from "../../shared/wire";
import { api } from "@/state/api";
import { t } from "./i18n";
import { listenLiveFrames } from "./live-events";

export type ChatOnPhase = "idle" | "starting" | "live" | "paused" | "failed";

export interface ChatOnView {
  phase: ChatOnPhase;
  speaking: boolean;
  muted: boolean;
  /** What the voice is saying, and what it heard him say. */
  caption: string;
  heard: string;
  /** Results and requests waiting to be spoken while paused. */
  waiting: number;
  notice: string | null;
  /** False when this page may not use Chat on (no admin rights). */
  available: boolean;
  /** Chat on is running on another device: this one keeps quiet (no voice wake here meanwhile). */
  elsewhere: boolean;
}

const IDLE: ChatOnView = { phase: "idle", speaking: false, muted: false, caption: "", heard: "", waiting: 0, notice: null, available: false, elsewhere: false };
const CAPTION_CHARS = 200;
const DEVICE_KEY = "omb-chat-on-device";
const ICE_WAIT_MS = 4_000;

let view: ChatOnView = IDLE;
let generation = 0;
let microphone: MediaStream | null = null;
let peer: RTCPeerConnection | null = null;
let audio: HTMLAudioElement | null = null;
let stopFrames: (() => void) | null = null;
const watchers = new Set<() => void>();

function set(patch: Partial<ChatOnView>): void {
  view = { ...view, ...patch };
  for (const watcher of Array.from(watchers)) watcher();
}

export function chatOnView(): ChatOnView {
  return view;
}

function subscribe(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

export function useChatOn(): ChatOnView {
  return useSyncExternalStore(subscribe, chatOnView, chatOnView);
}

/** This page's own id, so a wake reaches only the device that started the Chat on. */
export function chatOnDevice(): string {
  try {
    const saved = localStorage.getItem(DEVICE_KEY);
    if (saved && /^[\w-]{1,80}$/.test(saved)) return saved;
    const made = `d-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return "d-page";
  }
}

/**
 * More than one device may hear the same "nome on" (the PC and the phone in one room). The server picks one: the device
 * that heard it clearest. Only the winner answers. When the server can't be asked, this device answers.
 */
export async function claimWake(score: number): Promise<boolean> {
  try {
    const { win } = await api<{ win?: unknown }>("/api/live/wake-claim", {
      method: "POST",
      // The device in his hand (the app in front) counts more than one he isn't looking at.
      body: JSON.stringify({ device: chatOnDevice(), score: Math.min(10_000, Math.round(score * (inFront() ? 4 : 1) * 100) / 100) }),
      timeoutMs: 8_000,
    });
    return Boolean(win);
  } catch {
    return true;
  }
}

function inFront(): boolean {
  try {
    return document.visibilityState === "visible" && document.hasFocus();
  } catch {
    return false;
  }
}

/** Follows the server's Chat on frames: a pause or end said by voice, and a wake while paused. */
export function watchChatOn(): () => void {
  stopFrames?.();
  const stop = listenLiveFrames({ onFrame: (frame: ServerFrame) => {
    if (frame.kind === "chat-on") onServerState(frame.state);
  } });
  stopFrames = stop;
  void api<{ state: ChatOnState }>("/api/live/chat-on").then(({ state }) => {
    set({ available: true });
    onServerState(state);
  }, () => set({ available: false }));
  return () => {
    stop();
    if (stopFrames === stop) stopFrames = null;
  };
}

function onServerState(state: ChatOnState): void {
  const running = state.status === "live" || state.status === "connecting";
  set({ waiting: state.waiting, elsewhere: running && view.phase !== "live" && view.phase !== "starting" });
  // While this page is still opening the call, its own start answers for it: a frame from before that start is stale.
  if ((state.status === "paused" || state.status === "idle") && view.phase === "live") {
    // Paused or ended on the server (by voice, or past a spending cap): this page lets go too.
    release();
    set({ phase: state.status === "paused" ? "paused" : "idle", speaking: false, caption: "", heard: "" });
    return;
  }
  if (state.status === "paused" && view.phase === "idle") set({ phase: "paused" });
  if (state.status === "idle" && view.phase === "paused") set({ phase: "idle" });
  lastWake = Boolean(state.wake) && state.status === "paused";
  if (!lastWake || view.phase !== "paused") {
    if (fallback) clearTimeout(fallback);
    fallback = null;
    return;
  }
  if (!state.device || state.device === chatOnDevice()) {
    void startChatOn();
    return;
  }
  // The device that started it is off or closed: if it hasn't picked up in a few seconds, the one in front of him does
  // (one device only, as for the voice wake).
  fallback ??= setTimeout(() => {
    fallback = null;
    if (!lastWake || view.phase !== "paused") return;
    void claimWake(1).then((win) => {
      if (win && lastWake && view.phase === "paused") void startChatOn();
    });
  }, WAKE_FALLBACK_MS);
}

/** How long the device that started Chat on gets to pick up a result before another device does. */
export const WAKE_FALLBACK_MS = 6_000;
let lastWake = false;
let fallback: ReturnType<typeof setTimeout> | null = null;

export async function startChatOn(): Promise<void> {
  if (view.phase === "starting" || view.phase === "live") return;
  release();
  const mine = ++generation;
  set({ phase: "starting", notice: null, caption: "", heard: "", speaking: false, muted: false, elsewhere: false });
  try {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") throw new Error(t("chatOn.noDevice"));
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (mine !== generation) return void stream.getTracks().forEach((track) => track.stop());
    microphone = stream;
    const connection = new RTCPeerConnection();
    peer = connection;
    connection.ontrack = (event) => {
      if (mine !== generation) return;
      audio ??= Object.assign(document.createElement("audio"), { autoplay: true });
      audio.srcObject = new MediaStream([event.track]);
      void audio.play().catch(() => set({ notice: t("chatOn.clickToHear") }));
    };
    connection.onconnectionstatechange = () => {
      if (mine !== generation) return;
      if (connection.connectionState === "failed") void fail(t("chatOn.dropped"));
    };
    for (const track of stream.getAudioTracks()) connection.addTrack(track, stream);
    const events = connection.createDataChannel("oai-events");
    events.onmessage = (event) => {
      if (mine === generation) onEvent(event.data);
    };
    await connection.setLocalDescription(await connection.createOffer());
    await iceGathered(connection);
    if (mine !== generation) return;
    const sdp = connection.localDescription?.sdp;
    if (!sdp) throw new Error(t("chatOn.couldNotStart"));
    const answer = await api<{ sdp: string; state: ChatOnState }>("/api/live/chat-on/session", {
      method: "POST",
      body: JSON.stringify({ sdp, device: chatOnDevice() }),
      timeoutMs: 35_000,
    });
    if (mine !== generation) {
      void api("/api/live/chat-on/end", { method: "POST", body: JSON.stringify({ pause: true }) }).catch(() => undefined);
      return;
    }
    await connection.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    set({ phase: "live", waiting: 0 });
    // A close that came while the call was opening was set aside above: ask once more now that it is open.
    void api<{ state: ChatOnState }>("/api/live/chat-on").then(({ state }) => {
      if (mine === generation) onServerState(state);
    }, () => undefined);
  } catch (error) {
    if (mine !== generation) return;
    release();
    const denied = error instanceof DOMException && error.name === "NotAllowedError";
    set({ ...IDLE, available: view.available, phase: "failed", notice: denied ? t("chatOn.micBlocked") : error instanceof Error ? error.message : String(error) });
  }
}

/** Ends the connection to OpenAI; the work he sent stays followed. */
export async function pauseChatOn(): Promise<void> {
  generation += 1;
  release();
  set({ phase: "paused", speaking: false, caption: "", heard: "" });
  await api("/api/live/chat-on/end", { method: "POST", body: JSON.stringify({ pause: true }) }).catch(() => undefined);
}

export async function endChatOn(): Promise<void> {
  generation += 1;
  release();
  set({ ...IDLE, available: view.available });
  await api("/api/live/chat-on/end", { method: "POST", body: JSON.stringify({ pause: false }) }).catch(() => undefined);
}

export function setChatOnMuted(muted: boolean): void {
  for (const track of microphone?.getAudioTracks() ?? []) track.enabled = !muted;
  set({ muted });
}

async function fail(text: string): Promise<void> {
  generation += 1;
  release();
  set({ ...IDLE, available: view.available, phase: "failed", notice: text });
  await api("/api/live/chat-on/end", { method: "POST", body: JSON.stringify({ pause: true }) }).catch(() => undefined);
}

/** Nothing stays on after a pause or an end: microphone, connection and audio. */
function release(): void {
  microphone?.getTracks().forEach((track) => track.stop());
  microphone = null;
  try {
    peer?.close();
  } catch {}
  peer = null;
  if (audio) audio.srcObject = null;
}

function onEvent(raw: unknown): void {
  let event: { type?: unknown; delta?: unknown };
  try {
    event = JSON.parse(String(raw)) as { type?: unknown; delta?: unknown };
  } catch {
    return;
  }
  const delta = typeof event.delta === "string" ? event.delta : "";
  switch (event.type) {
    case "response.created":
      set({ caption: "" });
      return;
    case "response.output_audio_transcript.delta":
      set({ caption: (view.caption + delta).slice(-CAPTION_CHARS) });
      return;
    case "conversation.item.input_audio_transcription.delta":
      set({ heard: (view.heard + delta).slice(-CAPTION_CHARS) });
      return;
    case "input_audio_buffer.speech_started":
      set({ heard: "" });
      return;
    case "output_audio_buffer.started":
      set({ speaking: true });
      return;
    case "output_audio_buffer.stopped":
    case "output_audio_buffer.cleared":
      set({ speaking: false });
      return;
    default:
      return;
  }
}

function iceGathered(connection: RTCPeerConnection): Promise<void> {
  if (connection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(done, ICE_WAIT_MS);
    function done() {
      clearTimeout(timeout);
      connection.removeEventListener("icegatheringstatechange", onState);
      resolve();
    }
    function onState() {
      if (connection.iceGatheringState === "complete") done();
    }
    connection.addEventListener("icegatheringstatechange", onState);
  });
}
