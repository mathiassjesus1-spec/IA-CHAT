import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ChatOn, chatOnInstructions, findBot, type ChatOnBot, type ChatOnDeps } from "./chat-on.ts";
import type { LiveSocket } from "./live-call-controller.ts";
import { RealtimeSpend, realtimeEndpoint } from "./live-realtime.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { Message } from "./store.ts";

const BOTS: ChatOnBot[] = [
  { id: "chief", name: "Chief Boss", threadId: "t-chief", model: "claude opus" },
  { id: "grok", name: "Grok Bot", threadId: "t-grok", model: "xai grok-4" },
  { id: "dlab", name: "Dlab", threadId: "t-dlab", model: "codex gpt-5" },
];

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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("findBot", () => {
  it("finds a bot by its whole name, its first word, or a name heard a little wrong", () => {
    expect(findBot(BOTS, "chief boss")?.id).toBe("chief");
    expect(findBot(BOTS, "Grok")?.id).toBe("grok");
    expect(findBot(BOTS, "dilab")?.id).toBe("dlab");
    expect(findBot(BOTS, "Fintec")).toBeUndefined();
  });
});

describe("chatOnInstructions", () => {
  it("names the bots, the chief and its own model, in Portuguese without dashes", () => {
    const text = chatOnInstructions(BOTS, BOTS[0], "gpt-realtime-2.1");
    expect(text).toContain("mande para Chief Boss");
    expect(text).toContain("- Grok Bot");
    expect(text).toContain("gpt-realtime-2.1");
    expect(text).not.toMatch(/[—–]/);
  });
});

describe("ChatOn", () => {
  let socket: FakeSocket;
  let listener: (change: { type: string; threadId?: string; message?: Message }) => void;
  let sentToBots: Array<{ botId: string; threadId: string; text: string }>;
  let responded: Array<{ requestId: string; behavior: string }>;
  let frames: Array<Record<string, unknown>>;
  let chatOn: ChatOn;
  const auth = { kind: "loopback", scopes: ["admin"], trust: "owner" } as unknown as RequestAuth;

  beforeEach(() => {
    socket = new FakeSocket();
    sentToBots = [];
    responded = [];
    frames = [];
    const deps: ChatOnDeps = {
      bots: () => BOTS,
      chief: () => BOTS[0],
      send: async (input) => {
        sentToBots.push(input);
        return { messageId: `m${sentToBots.length}` };
      },
      newChat: async ({ botId }) => `new-${botId}`,
      messages: () => [],
      activity: () => "idle",
      respond: async (input) => {
        responded.push(input);
        return { ok: true };
      },
      onChange: (fn) => {
        listener = fn;
        return () => undefined;
      },
      broadcast: (state) => frames.push(state as unknown as Record<string, unknown>),
      settings: () => ({ key: "sk", endpoint: realtimeEndpoint(undefined, {}), voice: "marin", language: "pt-BR" }),
      refusal: () => null,
      createSession: async () => ({ sessionId: "rtc_1", sdp: "v=0 answer" }),
      openSocket: () => socket,
      hangUp: async () => undefined,
      spend: new RealtimeSpend(join(mkdtempSync(join(tmpdir(), "chat-on-")), "spend.json")),
      env: {},
    };
    chatOn = new ChatOn(deps);
  });

  async function startLive() {
    const started = await chatOn.start({ auth, sdp: "v=0 offer", device: "pc" });
    socket.open();
    return started;
  }

  function heard(text: string) {
    socket.emit({ type: "input_audio_buffer.speech_started", item_id: "i", audio_start_ms: 0 });
    socket.emit({ type: "input_audio_buffer.speech_stopped", item_id: "i", audio_end_ms: 500 });
    socket.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "i", transcript: text });
  }

  let calls = 0;
  async function tool(name: string, args: Record<string, unknown>) {
    const id = `c${++calls}`;
    socket.emit({ type: "response.function_call_arguments.done", call_id: id, name, arguments: JSON.stringify(args) });
    for (let i = 0; i < 5; i++) await tick();
    const output = socket.sent.find((event) => event.type === "conversation.item.create" && (event.item as { call_id?: string }).call_id === id);
    return (output?.item as { output?: string } | undefined)?.output;
  }

  it("answers the page with OpenAI's SDP and goes live", async () => {
    const started = await startLive();
    expect(started.sdp).toBe("v=0 answer");
    // An "idle" frame during the start would make the page drop the connection it is opening.
    expect(frames.map((frame) => frame.status)).toEqual(["connecting", "live"]);
    expect(chatOn.state()).toEqual({ status: "live", device: "pc", waiting: 0 });
  });

  it("sends a request to the bot he names, and to the chief when he names none", async () => {
    await startLive();
    expect(await tool("falar_com_bot", { bot: "grok", pedido: "pesquisa o preço" })).toBe("Mandei para Grok Bot.");
    expect(await tool("falar_com_bot", { pedido: "resume o dia" })).toBe("Mandei para Chief Boss.");
    expect(sentToBots).toEqual([
      { auth, botId: "grok", threadId: "t-grok", text: "pesquisa o preço" },
      { auth, botId: "chief", threadId: "t-chief", text: "resume o dia" },
    ]);
  });

  it("opens a new chat on the bot that runs the model he names", async () => {
    await startLive();
    expect(await tool("novo_chat", { modelo: "Codex", pedido: "revisa o código" })).toMatch(/Dlab no Codex/);
    expect(sentToBots[0]).toMatchObject({ botId: "dlab", threadId: "new-dlab" });
  });

  it("speaks a bot's answer to a request it sent", async () => {
    await startLive();
    await tool("falar_com_bot", { bot: "grok", pedido: "pesquisa" });
    socket.sent = [];
    listener({ type: "message", threadId: "t-grok", message: { id: "r1", role: "bot", kind: "text", text: "Achei três lojas.", turnTerminal: true, requestMessageId: "m1" } as unknown as Message });
    await tick();
    const spoken = socket.sent.find((event) => event.type === "conversation.item.create") as { item: { content: Array<{ text: string }> } };
    expect(spoken.item.content[0].text).toContain("Grok Bot terminou: Achei três lojas.");
  });

  it("wakes the paused Chat on with a result he asked to hear", async () => {
    await startLive();
    await tool("falar_com_bot", { bot: "grok", pedido: "monitora", avisar: true });
    await chatOn.end(true);
    expect(chatOn.state().status).toBe("paused");
    listener({ type: "message", threadId: "t-grok", message: { id: "r1", role: "bot", kind: "text", text: "Pronto.", turnTerminal: true, requestMessageId: "m1" } as unknown as Message });
    await tick();
    expect(chatOn.state()).toMatchObject({ status: "paused", waiting: 1, wake: true, device: "pc" });
    expect(frames.at(-1)).toMatchObject({ wake: true });
  });

  it("passes only his own spoken yes on to an approval request", async () => {
    await startLive();
    await tool("falar_com_bot", { bot: "chief", pedido: "posta" });
    listener({ type: "message", threadId: "t-chief", message: { id: "card1", role: "bot", kind: "options", card: { requestId: "req1", tool: "post", title: "Postar", subtitle: "no Instagram", options: ["Allow", "Deny"] } } as unknown as Message });
    await tick();
    heard("pode ver o texto antes?");
    expect(await tool("responder_pedido", {})).toMatch(/Não ouvi um sim ou não claro/);
    expect(responded).toEqual([]);
    socket.sent = [];
    heard("Sim, pode.");
    expect(await tool("responder_pedido", {})).toMatch(/Aprovado/);
    expect(responded).toMatchObject([{ requestId: "req1", behavior: "allow", threadId: "t-chief" }]);
  });

  it("tells him which names exist when it does not know the bot", async () => {
    await startLive();
    expect(await tool("ver_conversa", { bot: "Fintec" })).toBe("Não achei um bot chamado Fintec. Os bots são: Chief Boss, Grok Bot, Dlab.");
  });
});
