// Live calls on OpenAI's Realtime API (gpt-realtime-2.1 and its siblings), chosen as the OpenAI call model in Call settings.
// The harness opens the call: it makes a short-lived client secret with the real key, trades the page's WebRTC offer for
// OpenAI's answer, and keeps the call's control socket (the "sideband", wss …/realtime?call_id=…) to itself. The page
// holds only the audio. RealtimeSideband reads that socket as the controller reads GPT-Live's: what the person said,
// what the voice said and each `delegate` tool call, and turns the controller's appends into tool results and messages.
// Lessons kept from the owner's ChatGroup (app/voz/CHAMADA.md): minimal reasoning, no answer by itself (a reply is asked
// for only after the words were heard and are not noise), nothing spoken before a tool call, short replies, a cap per
// call and per month.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LiveHistoryLimits } from "../shared/wire.ts";
import type { LiveSocket } from "./live-call-controller.ts";
import { LiveSessionError, liveBaseUrl, MAX_SDP_BYTES, type LiveBot, type LiveEndpoint, type LiveHistoryMessage } from "./live-call.ts";
import { FISH_DELEGATE_TOOL, FISH_UPDATE_PREFIX, fishInstructions } from "./live-fish.ts";
import { defaultDataDir } from "./data-dir.ts";

export const REALTIME_DEFAULT_MODEL = "gpt-realtime-2.1";
/** The Realtime models Call settings offer, best first. */
export const REALTIME_MODELS = ["gpt-realtime-2.1", "gpt-realtime-mini"] as const;
export const REALTIME_VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"] as const;
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const CREATE_TIMEOUT_MS = 20_000;
/** How long a delegate call waits for the controller's first word on it; later words arrive as updates. Short: the
 * person hears "I'm on it" in about a second instead of waiting in silence for the bot. */
const DELEGATE_ANSWER_MS = 1_500;
/** A tool call can come before the person's words are written; it waits for them this long at most. */
const HEARD_WAIT_MS = 2_500;
const HANG_UP_TIMEOUT_MS = 5_000;
/** The longest a heard item may wait for its words before replies stop waiting for them. */
const UNWRITTEN_MAX_MS = 6_000;

/** US$ per million tokens. Estimated: the bill is OpenAI's. */
const PRICES: Record<string, { audioIn: number; audioCached: number; textIn: number; textCached: number; audioOut: number; textOut: number }> = {
  "gpt-realtime-2.1": { audioIn: 32, audioCached: 0.4, textIn: 4, textCached: 0.4, audioOut: 64, textOut: 24 },
  "gpt-realtime-mini": { audioIn: 10, audioCached: 0.3, textIn: 0.6, textCached: 0.06, audioOut: 20, textOut: 2.4 },
};
/** The caps ChatGroup used, in US$; OMB_REALTIME_CAP_CALL_USD and OMB_REALTIME_CAP_MONTH_USD change them. */
export const REALTIME_CAP_CALL_USD = 0.5;
export const REALTIME_CAP_MONTH_USD = 10;

export function isRealtimeModel(model: string | undefined): boolean {
  return typeof model === "string" && (REALTIME_MODELS as readonly string[]).includes(model);
}

export function realtimeEndpoint(model: string | undefined, env: NodeJS.ProcessEnv = process.env): LiveEndpoint {
  return { provider: "realtime", apiBase: `${liveBaseUrl(env)}/v1`, model: isRealtimeModel(model) ? model! : REALTIME_DEFAULT_MODEL };
}

export function realtimeVoice(voice: string | undefined): string {
  const name = voice?.trim().toLowerCase() ?? "";
  return (REALTIME_VOICES as readonly string[]).includes(name) ? name : "marin";
}

/** What the Realtime model is told, after the bot's own persona and delegation policy. */
const REALTIME_RULES = [
  "Before calling the delegate tool, say nothing: its result tells you what to say.",
  "Keep every reply to one or two short sentences, about ten seconds. Never read out lists or long text; the full answer stays in the chat.",
  "If you only hear noise, or words that are clearly not meant for you, stay silent.",
];

export function realtimeSessionConfig(input: { model: string; instructions: string; voice: string; language?: string; names?: string[]; tools?: unknown[] }): Record<string, unknown> {
  const language = /^pt/i.test(input.language ?? "") ? "pt" : /^[a-z]{2}/i.exec(input.language ?? "")?.[0]?.toLowerCase();
  const prompt = (input.names ?? []).filter(Boolean).join(", ").slice(0, 300);
  return {
    type: "realtime",
    model: input.model,
    instructions: `${input.instructions}\n\n${REALTIME_RULES.join("\n")}`,
    tool_choice: "auto",
    tools: input.tools ?? [{
      type: "function",
      name: FISH_DELEGATE_TOOL,
      description: "Hands the user's request to the assistant that does the work: looking things up, using apps and files, running tasks.",
      parameters: { type: "object", properties: { request: { type: "string", description: "What the user asked for, in their own words." } }, required: ["request"] },
    }],
    truncation: { type: "retention_ratio", retention_ratio: 0.8 },
    audio: {
      input: {
        // The transcription prompt is vocabulary only: a sentence there came back as speech in silence (ZhuLi).
        transcription: { model: TRANSCRIBE_MODEL, ...(language ? { language } : {}), ...(prompt ? { prompt } : {}) },
        // No reply by itself: RealtimeSideband asks for one once the words are written and are not noise.
        turn_detection: { type: "semantic_vad", eagerness: "medium", create_response: false, interrupt_response: true },
        noise_reduction: { type: "near_field" },
      },
      output: { voice: realtimeVoice(input.voice) },
    },
    // Hidden reasoning is paid output and came out spoken ("let me organize this") in ChatGroup.
    reasoning: { effort: "minimal" },
    max_output_tokens: 1500,
  };
}

export interface CreateRealtimeSessionInput {
  key: string;
  sdp: string;
  endpoint: LiveEndpoint;
  bot: LiveBot;
  history: LiveHistoryMessage[];
  cloudHome: boolean;
  voice: string;
  language?: string;
  historyLimits?: Partial<LiveHistoryLimits>;
  fetchImpl?: typeof fetch;
  /** Chat on: its own instructions, tools and names to hear, in place of a bot's. */
  own?: { instructions: string; tools: unknown[]; names: string[] };
}

/** `sessionId` is OpenAI's call id (`rtc_…`), which the sideband attaches to. Errors carry a status and a message fit for
 * the user: never the key, never OpenAI's raw body. */
export async function createRealtimeLiveSession(input: CreateRealtimeSessionInput): Promise<{ sessionId: string; sdp: string }> {
  const key = input.key.trim();
  if (!key) throw new LiveSessionError("Live calls use your own OpenAI key. Add it in Settings → AI → Other services.", 409);
  if (!input.sdp.trim() || Buffer.byteLength(input.sdp) > MAX_SDP_BYTES) throw new LiveSessionError("The call could not start: the connection offer was invalid.", 400);
  const fetchImpl = input.fetchImpl ?? fetch;
  const session = realtimeSessionConfig({
    model: input.endpoint.model,
    instructions: input.own?.instructions ?? fishInstructions(input.bot, input.history, { cloudHome: input.cloudHome, historyLimits: input.historyLimits, provider: "realtime" }),
    voice: input.voice,
    language: input.language,
    names: input.own?.names ?? [input.bot.name],
    ...(input.own ? { tools: input.own.tools } : {}),
  });
  // A model that refuses minimal reasoning or the output cap still gets its call: low reasoning, then neither.
  const { reasoning: _reasoning, max_output_tokens: _cap, ...plain } = session;
  const attempts = [session, { ...session, reasoning: { effort: "low" } }, plain];
  let secret = "";
  for (const attempt of attempts) {
    const response = await post(fetchImpl, `${input.endpoint.apiBase}/realtime/client_secrets`, {
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ session: attempt }),
    });
    if (response.ok) {
      const body = await response.json().catch(() => null) as { value?: unknown } | null;
      secret = typeof body?.value === "string" ? body.value : "";
      if (!secret) throw new LiveSessionError("OpenAI returned an unexpected answer. Try the call again.", 502);
      break;
    }
    const text = await response.text().catch(() => "");
    if (response.status === 400 && /reasoning|effort|max_output_tokens/i.test(text) && attempt !== plain) continue;
    throw new LiveSessionError(realtimeErrorMessage(response.status, text), response.status === 429 ? 429 : 502);
  }
  const call = await post(fetchImpl, `${input.endpoint.apiBase}/realtime/calls`, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/sdp" },
    body: input.sdp,
  });
  if (!call.ok) {
    const text = await call.text().catch(() => "");
    throw new LiveSessionError(realtimeErrorMessage(call.status, text), call.status === 429 ? 429 : 502);
  }
  const sdp = await call.text().catch(() => "");
  const sessionId = /rtc_[\w-]+/.exec(call.headers.get("location") ?? "")?.[0];
  if (!sdp.trim() || !sessionId) throw new LiveSessionError("OpenAI returned an unexpected answer. Try the call again.", 502);
  return { sessionId, sdp };
}

async function post(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(CREATE_TIMEOUT_MS), ...init });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new LiveSessionError(timedOut ? "OpenAI did not answer in time. Try the call again." : "Could not reach OpenAI. Check the internet connection.", 502);
  }
}

export function realtimeErrorMessage(status: number, body: string): string {
  if (status === 401) return "OpenAI rejected the API key. Check the key for Live calls.";
  if (status === 403) return "This OpenAI project has no access to the Realtime model. Check the project's model access and billing.";
  if (status === 404) return "The Realtime model is not available for this OpenAI project.";
  if (status === 429 && /insufficient_quota/.test(body)) return "This OpenAI account has no credit left for calls. Add credit in OpenAI's billing settings, then call again.";
  if (status === 429) return "OpenAI is limiting calls right now. Try again in a moment.";
  if (status === 400) return "OpenAI rejected the call settings (HTTP 400).";
  return status >= 500 ? "OpenAI had a problem starting the call. Try again in a moment." : `OpenAI could not start the call (HTTP ${status}).`;
}

export function realtimeSidebandUrl(callId: string, endpoint: LiveEndpoint): string {
  return `${endpoint.apiBase.replace(/^http/, "ws")}/realtime?call_id=${encodeURIComponent(callId)}`;
}

/** OpenAI's estimated cost of one response, in US$, from `response.done`'s usage. */
export function realtimeResponseCost(model: string, usage: unknown): number {
  const price = PRICES[model] ?? PRICES[REALTIME_DEFAULT_MODEL];
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as { input_token_details?: Record<string, unknown>; output_token_details?: Record<string, unknown> };
  const n = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
  const inDetails = u.input_token_details ?? {};
  const cached = (inDetails.cached_tokens_details ?? {}) as Record<string, unknown>;
  const outDetails = u.output_token_details ?? {};
  const audioCached = n(cached.audio_tokens);
  const textCached = n(cached.text_tokens);
  const usd = Math.max(0, n(inDetails.audio_tokens) - audioCached) * price.audioIn + audioCached * price.audioCached
    + Math.max(0, n(inDetails.text_tokens) - textCached) * price.textIn + textCached * price.textCached
    + n(outDetails.audio_tokens) * price.audioOut + n(outDetails.text_tokens) * price.textOut;
  return usd / 1e6;
}

/** This month's Realtime spend, kept in the data folder so a restart does not reset it. */
export class RealtimeSpend {
  private readonly file: string;
  constructor(file: string = join(defaultDataDir(), "realtime-spend.json")) {
    this.file = file;
  }

  month(now: Date = new Date()): number {
    const data = this.read();
    return data.month === monthKey(now) ? data.usd : 0;
  }

  add(usd: number, now: Date = new Date()): void {
    if (!(usd > 0)) return;
    const key = monthKey(now);
    const data = this.read();
    const total = (data.month === key ? data.usd : 0) + usd;
    try {
      if (!existsSync(dirname(this.file))) mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ month: key, usd: Math.round(total * 1e6) / 1e6 }));
    } catch {}
  }

  private read(): { month: string; usd: number } {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as { month?: unknown; usd?: unknown };
      return { month: typeof data.month === "string" ? data.month : "", usd: typeof data.usd === "number" && Number.isFinite(data.usd) ? data.usd : 0 };
    } catch {
      return { month: "", usd: 0 };
    }
  }
}

function monthKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function capFrom(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const SOCKET = { connecting: 0, open: 1, closed: 3 } as const;
const PHANTOMS = [/legendas? (pela|por) comunidade/i, /amara\.?org/i, /inscreva-se/i, /^\W*$/];

type Op = { kind: "item"; item: Record<string, unknown> } | { kind: "respond" };

export interface RealtimeSidebandOptions {
  model: string;
  /** Ends the call on OpenAI (POST …/realtime/calls/{id}/hangup). */
  hangUp(): Promise<unknown>;
  spend?: RealtimeSpend;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Tools answered here, besides `delegate`: each gets the call's arguments once the person's words are written, and
   * its answer goes back to the voice as the tool's result. */
  tools?: Record<string, (args: Record<string, unknown>) => Promise<string>>;
}

/** The controller's sideband for a "realtime" call: GPT-Live's events in, Realtime's events out. */
export class RealtimeSideband implements LiveSocket {
  readyState: number = SOCKET.connecting;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private readonly inner: LiveSocket;
  private readonly options: RealtimeSidebandOptions;
  private readonly now: () => number;
  private readonly spend: RealtimeSpend;
  private readonly capCall: number;
  private readonly capMonth: number;
  /** Wall time at audio time 0, set again on each speech event OpenAI times. */
  private zero = 0;
  private readonly speech = new Map<string, { start: number; end: number }>();
  /** Items heard and not written yet. */
  private readonly unwritten = new Set<string>();
  private userSpeaking = false;
  private responding = false;
  private outputStart = 0;
  private queue: Op[] = [];
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
  private held: Array<{ id: string; name: string; args: string }> = [];
  private heldTimer: ReturnType<typeof setTimeout> | null = null;
  private callCost = 0;
  private capped = false;
  private ending = false;
  private ended = false;

  constructor(inner: LiveSocket, options: RealtimeSidebandOptions) {
    this.inner = inner;
    this.options = options;
    this.now = options.now ?? Date.now;
    this.spend = options.spend ?? new RealtimeSpend();
    const env = options.env ?? process.env;
    this.capCall = capFrom(env.OMB_REALTIME_CAP_CALL_USD, REALTIME_CAP_CALL_USD);
    this.capMonth = capFrom(env.OMB_REALTIME_CAP_MONTH_USD, REALTIME_CAP_MONTH_USD);
    inner.onopen = () => {
      this.readyState = SOCKET.open;
      this.zero = this.now();
      this.onopen?.({});
      if (this.spend.month() >= this.capMonth) this.overCap("month");
    };
    inner.onmessage = (event) => this.receive(event.data);
    inner.onerror = (event) => this.onerror?.(event);
    inner.onclose = () => this.closed();
  }

  send(data: string): void {
    if (this.readyState === SOCKET.closed) throw new Error("sideband closed");
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (event.type === "session.close") {
      void this.end();
      return;
    }
    const kind = /^session\.(instructions|thinking|commentary)\.append$/.exec(String(event.type))?.[1];
    if (!kind || typeof event.content !== "string" || !event.content) return;
    const id = typeof event.delegation_id === "string" ? event.delegation_id : "";
    const timer = id ? this.waiting.get(id) : undefined;
    if (timer !== undefined) {
      clearTimeout(timer);
      this.waiting.delete(id);
      this.answerTool(id, event.content);
      return;
    }
    // A status note is for the voice to know, not to read out.
    this.push({ kind: "item", item: userText(`${FISH_UPDATE_PREFIX} ${event.content}`) });
    if (kind !== "thinking") this.push({ kind: "respond" });
  }

  close(): void {
    void this.end();
  }

  private receive(raw: unknown): void {
    const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : raw instanceof ArrayBuffer ? Buffer.from(raw).toString("utf8") : "";
    if (!text) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const itemId = typeof event.item_id === "string" ? event.item_id : "";
    switch (event.type) {
      case "input_audio_buffer.speech_started": {
        const start = Number(event.audio_start_ms);
        if (Number.isFinite(start)) this.zero = this.now() - start;
        this.userSpeaking = true;
        if (itemId) this.speech.set(itemId, { start: Number.isFinite(start) ? start : this.clock(), end: this.clock() });
        return;
      }
      case "input_audio_buffer.speech_stopped": {
        const end = Number(event.audio_end_ms);
        if (Number.isFinite(end)) this.zero = this.now() - end;
        this.userSpeaking = false;
        if (itemId) {
          const span = this.speech.get(itemId) ?? { start: this.clock(), end: this.clock() };
          span.end = Number.isFinite(end) ? end : this.clock();
          this.speech.set(itemId, span);
          this.unwritten.add(itemId);
          // A transcription that never arrives must not hold replies forever.
          this.later(() => {
            if (!this.unwritten.delete(itemId)) return;
            this.releaseHeld();
            this.flush();
          }, UNWRITTEN_MAX_MS);
        }
        this.flush();
        return;
      }
      case "conversation.item.input_audio_transcription.completed": {
        this.unwritten.delete(itemId);
        const span = this.speech.get(itemId) ?? { start: this.clock(), end: this.clock() };
        this.speech.delete(itemId);
        const heard = String(event.transcript ?? "").replace(/\s+/g, " ").trim();
        if (heard && !PHANTOMS.some((phantom) => phantom.test(heard))) {
          this.deliver({ type: "session.input_transcript.delta", delta: `${heard} `, start_ms: span.start, end_ms: Math.max(span.start, span.end) });
          // Only now is a reply asked for: noise and phantom phrases cost nothing.
          if (!this.capped) this.push({ kind: "respond" });
        }
        this.releaseHeld();
        return;
      }
      case "conversation.item.input_audio_transcription.failed":
        this.unwritten.delete(itemId);
        this.speech.delete(itemId);
        this.releaseHeld();
        return;
      case "response.created":
        this.responding = true;
        this.outputStart = this.clock();
        return;
      case "response.output_audio_transcript.delta": {
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (delta) this.deliver({ type: "session.output_transcript.delta", delta, start_ms: this.outputStart, end_ms: Math.max(this.outputStart, this.clock()) });
        return;
      }
      case "response.function_call_arguments.done":
        this.toolCall(String(event.call_id ?? ""), String(event.name ?? ""), String(event.arguments ?? ""));
        return;
      case "response.done": {
        this.responding = false;
        const response = event.response as { usage?: unknown } | undefined;
        const cost = realtimeResponseCost(this.options.model, response?.usage);
        this.callCost += cost;
        this.spend.add(cost);
        if (this.capped) {
          if (!this.ending) this.later(() => void this.end(), 1_500);
          return;
        }
        if (this.callCost >= this.capCall) this.overCap("call");
        else if (this.spend.month() >= this.capMonth) this.overCap("month");
        this.flush();
        return;
      }
      case "error": {
        const error = event.error as { code?: unknown } | undefined;
        const code = typeof error?.code === "string" ? error.code : "error";
        if (code === "conversation_already_has_active_response") {
          this.responding = true;
          return;
        }
        this.deliver({ type: "error", error: { code } });
        return;
      }
      default:
        return;
    }
  }

  private toolCall(callId: string, name: string, args: string): void {
    if (!callId) return;
    const own = this.options.tools?.[name];
    if (name !== FISH_DELEGATE_TOOL && !own) {
      this.answerTool(callId, `There is no tool named ${name}.`);
      return;
    }
    // The controller reads the request from what it heard, so the words go first.
    this.held.push({ id: callId, name, args });
    if (!this.unwritten.size) return this.releaseHeld();
    this.heldTimer ??= setTimeout(() => this.releaseHeld(true), HEARD_WAIT_MS);
  }

  /** `force`: the wait for the words is over, written or not. */
  private releaseHeld(force = false): void {
    if (!this.held.length || (this.unwritten.size && !force)) return;
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = null;
    const calls = this.held;
    this.held = [];
    for (const { id, name, args } of calls) {
      const own = this.options.tools?.[name];
      if (own) {
        let parsed: Record<string, unknown> = {};
        try {
          const value = JSON.parse(args || "{}") as unknown;
          if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
        } catch {}
        void own(parsed).then((output) => this.answerTool(id, output), (error: unknown) => {
          this.answerTool(id, `It did not work: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}.`);
        });
        continue;
      }
      this.waiting.set(id, setTimeout(() => {
        this.waiting.delete(id);
        this.answerTool(id, "I am working on it; the result will follow as an update.");
      }, DELEGATE_ANSWER_MS));
      this.deliver({ type: "session.delegation.created", delegation: { id, target: "client" }, offset_ms: this.clock() });
    }
  }

  private answerTool(callId: string, output: string): void {
    this.push({ kind: "item", item: { type: "function_call_output", call_id: callId, output } });
    this.push({ kind: "respond" });
  }

  /** The person passed a spending cap: the voice says so, then the call ends. */
  private overCap(which: "call" | "month"): void {
    if (this.capped) return;
    this.capped = true;
    this.queue = [];
    const note = which === "call"
      ? "The spending limit for this call was reached. In one short sentence, tell the user you are hanging up because of the call's spending limit."
      : "The monthly spending limit for calls was reached. In one short sentence, tell the user you are hanging up because of the monthly spending limit.";
    this.push({ kind: "item", item: userText(`${FISH_UPDATE_PREFIX} ${note}`) });
    this.push({ kind: "respond" });
    this.later(() => void this.end(), 15_000);
  }

  private push(op: Op): void {
    if (this.ended) return;
    // One reply waits at a time: it answers everything queued before it.
    if (op.kind === "respond") this.queue = this.queue.filter((queued) => queued.kind !== "respond");
    this.queue.push(op);
    this.flush();
  }

  /** Items go at once; a reply waits until the voice is quiet and the person is not speaking. */
  private flush(): void {
    while (this.queue.length && this.inner.readyState === SOCKET.open && !this.ended) {
      const op = this.queue[0];
      if (op.kind === "respond" && (this.responding || this.userSpeaking || this.unwritten.size)) return;
      this.queue.shift();
      if (op.kind === "item") this.raw({ type: "conversation.item.create", item: op.item });
      else {
        this.responding = true;
        this.raw({ type: "response.create" });
      }
    }
  }

  private raw(event: Record<string, unknown>): void {
    try {
      this.inner.send(JSON.stringify(event));
    } catch {}
  }

  private async end(): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    if (this.heldTimer) clearTimeout(this.heldTimer);
    await Promise.race([
      this.options.hangUp().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, HANG_UP_TIMEOUT_MS)),
    ]);
    this.deliver({ type: "session.closed", ...(this.capped ? { reason: "expired" } : {}) });
    try {
      this.inner.close(1000);
    } catch {}
    this.closed();
  }

  private closed(): void {
    if (this.ended) return;
    this.ended = true;
    if (!this.ending) this.deliver({ type: "session.closed" });
    this.readyState = SOCKET.closed;
    this.onclose?.({});
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
  }

  private clock(): number {
    return Math.max(0, this.now() - this.zero);
  }

  private deliver(event: Record<string, unknown>): void {
    if (this.readyState === SOCKET.closed) return;
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

function userText(text: string): Record<string, unknown> {
  return { type: "message", role: "user", content: [{ type: "input_text", text }] };
}

/** Ends a Realtime call on OpenAI; best effort. */
export async function hangUpRealtimeCall(callId: string, key: string, endpoint: LiveEndpoint, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(`${endpoint.apiBase}/realtime/calls/${encodeURIComponent(callId)}/hangup`, {
      method: "POST",
      headers: { authorization: `Bearer ${key.trim()}` },
      redirect: "error",
      signal: AbortSignal.timeout(HANG_UP_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}
