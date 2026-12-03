import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOnState, ServerFrame } from "../../shared/wire";

const calls: Array<{ path: string; body?: unknown }> = [];
let onFrame: ((frame: ServerFrame) => void) | null = null;
let claimWins = true;

vi.mock("@/state/api", () => ({
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : undefined });
    if (path === "/api/live/chat-on") return { state: { status: "idle", waiting: 0 } };
    if (path === "/api/live/wake-claim") return { win: claimWins };
    throw new Error("not in this test");
  }),
}));
vi.mock("./live-events", () => ({
  listenLiveFrames: ({ onFrame: seen }: { onFrame: (frame: ServerFrame) => void }) => {
    onFrame = seen;
    return () => undefined;
  },
}));
vi.mock("./i18n", () => ({ t: (key: string) => key }));

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

// Opening the microphone never finishes here: a start shows as "starting".
vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise(() => undefined) } });
vi.stubGlobal("RTCPeerConnection", class {});
let mod: typeof import("./chat-on");
const chatOnDevice = () => mod.chatOnDevice();
const chatOnView = () => mod.chatOnView();
const WAKE_FALLBACK_MS = 6_000;

function frame(state: ChatOnState): void {
  onFrame!({ kind: "chat-on", state } as ServerFrame);
}

describe("a finished result wakes the paused Chat on", () => {
  let stop: () => void;
  beforeEach(async () => {
    vi.useFakeTimers();
    calls.length = 0;
    claimWins = true;
    vi.resetModules();
    mod = await import("./chat-on");
    expect(mod.WAKE_FALLBACK_MS).toBe(WAKE_FALLBACK_MS);
    stop = mod.watchChatOn();
    await vi.runOnlyPendingTimersAsync();
    frame({ status: "paused", waiting: 0, device: "other-device" });
    expect(chatOnView().phase).toBe("paused");
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("on the device that started it, at once", () => {
    frame({ status: "paused", waiting: 1, wake: true, device: chatOnDevice() });
    expect(chatOnView().phase).toBe("starting");
  });

  it("on another device when the first doesn't pick up, after asking the server which one", async () => {
    frame({ status: "paused", waiting: 1, wake: true, device: "other-device" });
    expect(chatOnView().phase).toBe("paused");
    await vi.advanceTimersByTimeAsync(WAKE_FALLBACK_MS + 10);
    expect(calls.some((call) => call.path === "/api/live/wake-claim")).toBe(true);
    expect(chatOnView().phase).toBe("starting");
  });

  it("not on another device when the first picked up in time", async () => {
    frame({ status: "paused", waiting: 1, wake: true, device: "other-device" });
    frame({ status: "connecting", waiting: 1, device: "other-device" });
    await vi.advanceTimersByTimeAsync(WAKE_FALLBACK_MS + 10);
    expect(calls.some((call) => call.path === "/api/live/wake-claim")).toBe(false);
    expect(chatOnView().elsewhere).toBe(true);
  });

  it("not on a device that lost the claim", async () => {
    claimWins = false;
    frame({ status: "paused", waiting: 1, wake: true, device: "other-device" });
    await vi.advanceTimersByTimeAsync(WAKE_FALLBACK_MS + 10);
    expect(chatOnView().phase).toBe("paused");
  });
});
