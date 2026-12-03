import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveSocket } from "./live-call-controller.ts";
import { createRealtimeLiveSession, RealtimeSideband, realtimeEndpoint, realtimeResponseCost, realtimeSidebandUrl, RealtimeSpend } from "./live-realtime.ts";

const bot = { name: "Chief Boss" };
const endpoint = realtimeEndpoint("gpt-realtime-2.1", {});

describe("createRealtimeLiveSession", () => {
  it("makes a client secret with the real key, then trades the offer with the secret, never the key", async () => {
    const calls: Array<{ url: string; auth: string | null; body: string }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: String(init.body) });
      if (url.endsWith("/client_secrets")) return new Response(JSON.stringify({ value: "ek_temp" }), { status: 200 });
      return new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_abc123" } });
    }) as typeof fetch;
    const result = await createRealtimeLiveSession({ key: "sk-real", sdp: "v=0 offer", endpoint, bot, history: [], cloudHome: false, voice: "marin", language: "pt-BR", fetchImpl });
    expect(result).toEqual({ sessionId: "rtc_abc123", sdp: "v=0 answer" });
    expect(calls[0].url).toBe("https://api.openai.com/v1/realtime/client_secrets");
    expect(calls[0].auth).toBe("Bearer sk-real");
    const session = JSON.parse(calls[0].body).session;
    expect(session.model).toBe("gpt-realtime-2.1");
    expect(session.audio.input.turn_detection.create_response).toBe(false);
    expect(session.audio.input.transcription.language).toBe("pt");
    expect(session.reasoning).toEqual({ effort: "minimal" });
    expect(session.tools[0].name).toBe("delegate");
    expect(calls[1].url).toBe("https://api.openai.com/v1/realtime/calls");
    expect(calls[1].auth).toBe("Bearer ek_temp");
    expect(calls[1].body).toBe("v=0 offer");
  });

  it("tries again without minimal reasoning when OpenAI refuses it", async () => {
    const sessions: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/client_secrets")) {
        sessions.push(JSON.parse(String(init.body)).session);
        return sessions.length === 1
          ? new Response(JSON.stringify({ error: { message: "reasoning.effort minimal is not supported" } }), { status: 400 })
          : new Response(JSON.stringify({ value: "ek_temp" }), { status: 200 });
      }
      return new Response("v=0 answer", { status: 201, headers: { location: "/v1/realtime/calls/rtc_x" } });
    }) as typeof fetch;
    await createRealtimeLiveSession({ key: "sk", sdp: "v=0", endpoint, bot, history: [], cloudHome: false, voice: "", fetchImpl });
    expect(sessions[1].reasoning).toEqual({ effort: "low" });
  });

  it("explains a refused key without OpenAI's raw body", async () => {
    const fetchImpl = (async () => new Response("secret detail", { status: 401 })) as unknown as typeof fetch;
    await expect(createRealtimeLiveSession({ key: "sk", sdp: "v=0", endpoint, bot, history: [], cloudHome: false, voice: "", fetchImpl }))
      .rejects.toThrow("OpenAI rejected the API key");
  });
});

class FakeSocket implements LiveSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.({}); }
  open() { this.readyState = 1; this.onopen?.({}); }
  emit(event: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(event) }); }
}

describe("RealtimeSideband", () => {
  let inner: FakeSocket;
  let side: RealtimeSideband;
  let seen: Array<Record<string, unknown>>;
  let hungUp: number;
  let clock: number;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_000_000;
    inner = new FakeSocket();
    hungUp = 0;
    seen = [];
    const spend = new RealtimeSpend(join(mkdtempSync(join(tmpdir(), "rt-")), "spend.json"));
    side = new RealtimeSideband(inner, { model: "gpt-realtime-2.1", spend, env: {}, now: () => clock, hangUp: async () => { hungUp += 1; } });
    side.onmessage = (event) => seen.push(JSON.parse(String(event.data)));
    inner.open();
  });
  afterEach(() => vi.useRealTimers());

  it("passes what the person said, then asks for a reply only once it is written", () => {
    inner.emit({ type: "input_audio_buffer.speech_started", item_id: "i1", audio_start_ms: 1000 });
    inner.emit({ type: "input_audio_buffer.speech_stopped", item_id: "i1", audio_end_ms: 2500 });
    expect(inner.sent).toEqual([]);
    inner.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "Abre o relatório" });
    expect(seen).toContainEqual({ type: "session.input_transcript.delta", delta: "Abre o relatório ", start_ms: 1000, end_ms: 2500 });
    expect(inner.sent).toEqual([{ type: "response.create" }]);
  });

  it("spends nothing on noise or Whisper's phantom phrases", () => {
    inner.emit({ type: "input_audio_buffer.speech_started", item_id: "i1", audio_start_ms: 0 });
    inner.emit({ type: "input_audio_buffer.speech_stopped", item_id: "i1", audio_end_ms: 300 });
    inner.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "Legendas pela comunidade Amara.org" });
    expect(inner.sent).toEqual([]);
    expect(seen.filter((event) => event.type === "session.input_transcript.delta")).toEqual([]);
  });

  it("turns a delegate call into a delegation and answers it with the controller's first word", () => {
    inner.emit({ type: "response.created" });
    inner.emit({ type: "response.function_call_arguments.done", call_id: "call_1", name: "delegate", arguments: "{}" });
    expect(seen).toContainEqual(expect.objectContaining({ type: "session.delegation.created", delegation: { id: "call_1", target: "client" } }));
    side.send(JSON.stringify({ type: "session.thinking.append", delegation_id: "call_1", content: "Working on it." }));
    expect(inner.sent).toEqual([{ type: "conversation.item.create", item: { type: "function_call_output", call_id: "call_1", output: "Working on it." } }]);
    inner.emit({ type: "response.done", response: { usage: {} } });
    expect(inner.sent.at(-1)).toEqual({ type: "response.create" });
  });

  it("waits for the person's words before handing over a delegation", () => {
    inner.emit({ type: "input_audio_buffer.speech_started", item_id: "i1", audio_start_ms: 0 });
    inner.emit({ type: "input_audio_buffer.speech_stopped", item_id: "i1", audio_end_ms: 900 });
    inner.emit({ type: "response.function_call_arguments.done", call_id: "call_1", name: "delegate" });
    expect(seen.some((event) => event.type === "session.delegation.created")).toBe(false);
    inner.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "Pesquisa isso" });
    const order = seen.map((event) => event.type);
    expect(order.indexOf("session.input_transcript.delta")).toBeLessThan(order.indexOf("session.delegation.created"));
  });

  it("reads later results out, and keeps status notes quiet", () => {
    side.send(JSON.stringify({ type: "session.commentary.append", delegation_id: null, content: "Done: 3 files." }));
    expect(inner.sent).toEqual([
      { type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "[OpenMausBot] Done: 3 files." }] } },
      { type: "response.create" },
    ]);
    inner.sent = [];
    side.send(JSON.stringify({ type: "session.thinking.append", delegation_id: null, content: "Step 4 of 9." }));
    expect(inner.sent.map((event) => event.type)).toEqual(["conversation.item.create"]);
  });

  it("does not talk over the person", () => {
    inner.emit({ type: "input_audio_buffer.speech_started", item_id: "i1", audio_start_ms: 0 });
    side.send(JSON.stringify({ type: "session.commentary.append", content: "Result." }));
    expect(inner.sent.map((event) => event.type)).toEqual(["conversation.item.create"]);
  });

  it("hangs up on OpenAI when the call ends, then reports the session closed", async () => {
    let closed = false;
    side.onclose = () => { closed = true; };
    side.send(JSON.stringify({ type: "session.close" }));
    await vi.runAllTimersAsync();
    expect(hungUp).toBe(1);
    expect(seen.at(-1)).toEqual({ type: "session.closed" });
    expect(closed).toBe(true);
  });

  it("says goodbye and ends the call past the per-call spending cap", async () => {
    inner.emit({ type: "response.created" });
    inner.emit({ type: "response.done", response: { usage: { output_token_details: { audio_tokens: 10_000 } } } });
    const said = inner.sent.find((event) => event.type === "conversation.item.create") as { item: { content: Array<{ text: string }> } };
    expect(said.item.content[0].text).toMatch(/spending limit for this call/);
    inner.emit({ type: "response.created" });
    inner.emit({ type: "response.done", response: { usage: {} } });
    await vi.runAllTimersAsync();
    expect(hungUp).toBe(1);
    expect(seen.at(-1)).toEqual({ type: "session.closed", reason: "expired" });
  });
});

describe("Realtime costs and addresses", () => {
  it("prices a response from its usage", () => {
    expect(realtimeResponseCost("gpt-realtime-2.1", { input_token_details: { audio_tokens: 1_000_000 } })).toBeCloseTo(32);
    expect(realtimeResponseCost("gpt-realtime-2.1", { output_token_details: { audio_tokens: 1_000_000 } })).toBeCloseTo(64);
  });

  it("attaches the control socket by call id", () => {
    expect(realtimeSidebandUrl("rtc_1", endpoint)).toBe("wss://api.openai.com/v1/realtime?call_id=rtc_1");
  });

  it("keeps the month's spend across restarts", () => {
    const file = join(mkdtempSync(join(tmpdir(), "rt-")), "spend.json");
    new RealtimeSpend(file).add(1.25, new Date(2026, 11, 3));
    expect(new RealtimeSpend(file).month(new Date(2026, 11, 20))).toBeCloseTo(1.25);
    expect(new RealtimeSpend(file).month(new Date(2027, 0, 1))).toBe(0);
  });
});
