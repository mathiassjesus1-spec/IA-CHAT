// Chat on: one voice for all the bots, apart from each bot's own call. The voice (a Realtime model, gpt-realtime-2.1 by
// default) talks freely with the owner and puts the bots to work: it sends a request to the bot he names (the chief when
// he names none), opens a new chat, looks at what every bot is doing, reads their answers and approval requests out, and
// passes his spoken yes or no on. Pausing ends the connection to OpenAI, so a pause costs nothing; a result he asked to
// hear about wakes the paused Chat on again, on the device that started it, for six hours.
// Taken from the owner's ChatGroup (app/voz/CHAMADA.md, voz/chamada.js), where this was "Chat on".
import type { ChatOnState } from "../shared/wire.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { LiveSocket } from "./live-call-controller.ts";
import type { LiveEndpoint } from "./live-call.ts";
import type { Message } from "./store.ts";
import { spokenConsent } from "../shared/call-consent.ts";
import { liveCardKind, spokenApprovalPrompt } from "../packages/phone-protocol/src/live-approval.ts";
import { FISH_UPDATE_PREFIX } from "./live-fish.ts";
import { RealtimeSideband, realtimeSidebandUrl, type RealtimeSpend } from "./live-realtime.ts";

export const CHAT_ON_WAKE_MS = 6 * 60 * 60_000;
const RESULT_CHARS = 1_200;
const LOOK_CHARS = 280;

export interface ChatOnBot {
  id: string;
  name: string;
  title?: string;
  threadId: string;
  /** The model it runs on, as words ("claude-opus…", "codex…"), to find a bot by the model he names. */
  model?: string;
}

export type ChatOnStatus = ChatOnState["status"];

export interface ChatOnDeps {
  bots(): ChatOnBot[];
  /** The bot a request goes to when he names none: the chief. */
  chief(): ChatOnBot | undefined;
  send(input: { auth: RequestAuth; botId: string; threadId: string; text: string }): Promise<{ messageId?: string; queueId?: string }>;
  newChat(input: { auth: RequestAuth; botId: string; modelFrom?: string }): Promise<string>;
  messages(threadId: string): readonly Message[];
  activity(botId: string, threadId: string): "idle" | "working" | "waiting";
  respond(input: { auth: RequestAuth; threadId: string; requestId: string; behavior: "allow" | "deny" }): Promise<{ ok: true } | { ok: false; error: string }>;
  onChange(listener: (change: { type: string; threadId?: string; message?: Message }) => void): () => void;
  broadcast(state: ChatOnState): void;
  settings(): { key: string; endpoint: LiveEndpoint; voice: string; language?: string };
  refusal(auth: RequestAuth): string | null;
  createSession(input: { key: string; sdp: string; endpoint: LiveEndpoint; voice: string; language?: string; own: { instructions: string; tools: unknown[]; names: string[] } }): Promise<{ sessionId: string; sdp: string }>;
  openSocket(url: string, key: string, endpoint: LiveEndpoint): LiveSocket;
  hangUp(callId: string, key: string, endpoint: LiveEndpoint): Promise<unknown>;
  spend?: RealtimeSpend;
  env?: NodeJS.ProcessEnv;
  now?(): number;
  log?(line: string): void;
}

interface Watch {
  botId: string;
  botName: string;
  threadId: string;
  /** Request messages sent from here whose answers are spoken. */
  requests: Set<string>;
  /** He asked to be told when it is done: a result wakes a paused Chat on. */
  notify: boolean;
  since: number;
}

interface OpenCard {
  requestId: string;
  threadId: string;
  botName: string;
}

export class ChatOnError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Lowercase, without accents or anything but letters, digits and single spaces. */
export function plainName(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = keep;
    }
  }
  return row[b.length];
}

/** The bot he means by `said`: by its whole name, the start of it, or a name heard a little wrong. */
export function findBot(bots: readonly ChatOnBot[], said: string): ChatOnBot | undefined {
  const want = plainName(said);
  if (!want) return undefined;
  const named = bots.map((bot) => ({ bot, name: plainName(bot.name) }));
  return named.find((one) => one.name === want)?.bot
    ?? named.find((one) => one.name.startsWith(want) || want.startsWith(one.name))?.bot
    ?? named.find((one) => one.name.split(" ").includes(want))?.bot
    ?? named
      .map((one) => ({ ...one, gap: distance(one.name, want) }))
      .filter((one) => one.gap <= Math.max(1, Math.floor(one.name.length / 4)))
      .sort((a, b) => a.gap - b.gap)[0]?.bot;
}

function clip(text: string, chars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > chars ? `${flat.slice(0, chars).replace(/\s+\S*$/, "")}…` : flat;
}

export function chatOnInstructions(bots: readonly ChatOnBot[], chief: ChatOnBot | undefined, model: string): string {
  const list = bots.slice(0, 40).map((bot) => `- ${bot.name}${bot.title ? `, ${bot.title}` : ""}`).join("\n");
  return [
    "Você é o Chat, a voz central do IA-CHAT, o app do Matheus, numa ligação em português do Brasil. Fale como gente numa ligação: frases curtas e naturais, sem lista e sem markdown. Trate-o por você.",
    "Você conversa à vontade com ele. Papo, dúvida rápida e opinião você mesma responde, sem ferramenta.",
    "Trabalho de verdade (pesquisar, escrever, programar, mexer em arquivo ou site, monitorar, qualquer tarefa) quem faz são os bots dele. Você repassa o pedido completo, nas palavras dele e com o contexto do que ele disse antes:",
    `- falar_com_bot: para o bot que ele citar pelo nome. Se ele não citar nenhum, mande para ${chief ? chief.name : "o primeiro bot da lista"}.`,
    "- novo_chat: quando ele pedir uma conversa nova, ou um modelo pelo nome (Claude, Codex, Gemini, Grok...).",
    "- ver_o_que_todos_fazem e ver_conversa: para contar o que os bots estão fazendo, sem atrapalhar ninguém.",
    "- avisar_quando_terminar: quando ele pedir para avisar quando terminar, ou o trabalho for longo, como monitorar algo.",
    "- responder_pedido: só depois que ele falar sim ou não para um pedido de aprovação que você leu para ele. Nunca aprove por conta própria.",
    "- controlar_ligacao: quando ele pedir para pausar ou encerrar.",
    `Mensagens que começam com ${FISH_UPDATE_PREFIX} não são ele falando: são resultados, pedidos de aprovação e avisos dos bots. Conte em uma ou duas frases, dizendo qual bot fez.`,
    "Se ele estiver falando com outra pessoa ou com outra IA, fique em silêncio.",
    `Se ele perguntar qual modelo você é: você é a voz em tempo real da OpenAI (${model}), paga por uso pela chave dele. O trabalho é feito pelos bots, cada um com o modelo dele.`,
    "",
    "Os bots dele:",
    list || "- (nenhum bot ainda)",
  ].join("\n");
}

const TOOLS = [
  {
    type: "function", name: "falar_com_bot",
    description: "Manda o pedido dele para um bot fazer, no chat principal desse bot. Sem bot citado, vai para o chefe.",
    parameters: { type: "object", properties: {
      bot: { type: "string", description: "O nome do bot que ele citou. Vazio quando ele não citou nenhum." },
      pedido: { type: "string", description: "O pedido completo, nas palavras dele, com o contexto." },
      avisar: { type: "boolean", description: "true quando ele pediu para avisar quando terminar, ou o trabalho é longo." },
    }, required: ["pedido"] },
  },
  {
    type: "function", name: "novo_chat",
    description: "Abre uma conversa nova com um bot (o chefe, se ele não citar) e manda o pedido. Se ele citar um modelo, usa o bot que roda nesse modelo.",
    parameters: { type: "object", properties: {
      bot: { type: "string", description: "O bot citado, ou vazio." },
      modelo: { type: "string", description: "O modelo citado (Claude, Codex, Gemini...), ou vazio." },
      pedido: { type: "string", description: "O pedido completo." },
    }, required: ["pedido"] },
  },
  {
    type: "function", name: "ver_o_que_todos_fazem",
    description: "Diz o que cada bot está fazendo agora: trabalhando, esperando por ele ou livre, e o último pedido.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function", name: "ver_conversa",
    description: "Lê as últimas mensagens do chat principal de um bot, sem atrapalhar.",
    parameters: { type: "object", properties: { bot: { type: "string" } }, required: ["bot"] },
  },
  {
    type: "function", name: "avisar_quando_terminar",
    description: "Marca para avisar quando o bot terminar, mesmo com a ligação pausada (até 6 horas).",
    parameters: { type: "object", properties: { bot: { type: "string", description: "O bot, ou vazio para o último que recebeu pedido." } } },
  },
  {
    type: "function", name: "responder_pedido",
    description: "Responde o pedido de aprovação aberto com o sim ou o não que ele acabou de falar.",
    parameters: { type: "object", properties: { bot: { type: "string", description: "O bot do pedido, quando há mais de um aberto." } } },
  },
  {
    type: "function", name: "controlar_ligacao",
    description: "Pausa ou encerra o Chat on quando ele pedir.",
    parameters: { type: "object", properties: { acao: { type: "string", enum: ["pausar", "encerrar"] } }, required: ["acao"] },
  },
];

export class ChatOn {
  private readonly deps: ChatOnDeps;
  private readonly now: () => number;
  private status: ChatOnStatus = "idle";
  private device: string | undefined;
  private session: { id: string; key: string; endpoint: LiveEndpoint; sideband: RealtimeSideband; auth: RequestAuth } | null = null;
  private readonly watches = new Map<string, Watch>();
  private readonly cards = new Map<string, OpenCard>();
  private readonly spoken = new Set<string>();
  private waiting: string[] = [];
  private lastHeard = "";
  private lastBot: string | undefined;
  private wake = false;
  private readonly unsubscribe: () => void;

  constructor(deps: ChatOnDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    // Listeners run inside the store's write; the work goes after it.
    this.unsubscribe = deps.onChange((change) => queueMicrotask(() => this.onChange(change)));
  }

  state(): ChatOnState {
    return { status: this.status, ...(this.device ? { device: this.device } : {}), waiting: this.waiting.length, ...(this.wake ? { wake: true } : {}) };
  }

  dispose(): void {
    this.unsubscribe();
    void this.stop("idle");
  }

  async start(input: { auth: RequestAuth; sdp: string; device?: string }): Promise<{ id: string; sdp: string; state: ChatOnState }> {
    const refusal = this.deps.refusal(input.auth);
    if (refusal) throw new ChatOnError(refusal, 403);
    const settings = this.deps.settings();
    if (!settings.key.trim()) throw new ChatOnError("O Chat on usa a sua chave da OpenAI. Coloque em Configurações > IA > Outros serviços.", 409);
    // Only a running session is closed first: telling the page "idle" now would make it drop the connection it is opening.
    if (this.session) await this.stop("paused");
    this.device = input.device;
    this.wake = false;
    this.setStatus("connecting");
    const bots = this.deps.bots();
    const chief = this.deps.chief();
    let answer: { sessionId: string; sdp: string };
    try {
      answer = await this.deps.createSession({
        key: settings.key, sdp: input.sdp, endpoint: settings.endpoint, voice: settings.voice, language: settings.language,
        own: { instructions: chatOnInstructions(bots, chief, settings.endpoint.model), tools: TOOLS, names: ["Chat", ...bots.map((bot) => bot.name)] },
      });
    } catch (error) {
      this.setStatus(this.watches.size ? "paused" : "idle");
      throw error;
    }
    const inner = this.deps.openSocket(realtimeSidebandUrl(answer.sessionId, settings.endpoint), settings.key, settings.endpoint);
    const sideband = new RealtimeSideband(inner, {
      model: settings.endpoint.model,
      env: this.deps.env,
      ...(this.deps.spend ? { spend: this.deps.spend } : {}),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      hangUp: () => this.deps.hangUp(answer.sessionId, settings.key, settings.endpoint),
      tools: this.tools(input.auth),
    });
    const session = { id: answer.sessionId, key: settings.key, endpoint: settings.endpoint, sideband, auth: input.auth };
    this.session = session;
    sideband.onopen = () => {
      if (this.session !== session) return;
      this.setStatus("live");
      const waiting = this.waiting;
      this.waiting = [];
      for (const text of waiting) this.say(text);
    };
    sideband.onmessage = (event) => {
      if (this.session !== session) return;
      try {
        const parsed = JSON.parse(String(event.data)) as { type?: unknown; delta?: unknown };
        if (parsed.type === "session.input_transcript.delta" && typeof parsed.delta === "string") this.lastHeard = parsed.delta.trim();
      } catch {}
    };
    sideband.onclose = () => {
      if (this.session !== session) return;
      this.session = null;
      this.setStatus(this.liveWatches() ? "paused" : "idle");
    };
    this.deps.log?.(`[chat-on] started bots=${bots.length} model=${settings.endpoint.model}`);
    return { id: answer.sessionId, sdp: answer.sdp, state: this.state() };
  }

  /** `pause`: the work he sent stays followed for six hours, and a result he asked about wakes the Chat on. */
  async end(pause: boolean): Promise<ChatOnState> {
    await this.stop(pause ? "paused" : "idle");
    return this.state();
  }

  private async stop(next: "idle" | "paused"): Promise<void> {
    const session = this.session;
    this.session = null;
    if (next === "idle") {
      this.watches.clear();
      this.cards.clear();
      this.waiting = [];
      this.wake = false;
    }
    if (session) {
      try {
        session.sideband.send(JSON.stringify({ type: "session.close" }));
      } catch {}
    }
    this.setStatus(next);
  }

  private setStatus(status: ChatOnStatus): void {
    this.status = status;
    if (status === "live") this.wake = false;
    try {
      this.deps.broadcast(this.state());
    } catch {}
  }

  private liveWatches(): boolean {
    const now = this.now();
    for (const [threadId, watch] of this.watches) if (now - watch.since > CHAT_ON_WAKE_MS) this.watches.delete(threadId);
    return this.watches.size > 0;
  }

  /** Spoken now when live; kept for the next start otherwise. */
  private say(text: string, quiet = false): void {
    const sideband = this.session?.sideband;
    if (sideband && this.status === "live") {
      try {
        sideband.send(JSON.stringify({ type: quiet ? "session.thinking.append" : "session.commentary.append", delegation_id: null, content: text }));
        return;
      } catch {}
    }
    if (!quiet) this.waiting.push(text);
  }

  private watch(bot: ChatOnBot, threadId: string, notify: boolean, request?: string): Watch {
    const watch = this.watches.get(threadId) ?? { botId: bot.id, botName: bot.name, threadId, requests: new Set<string>(), notify: false, since: this.now() };
    watch.since = this.now();
    if (notify) watch.notify = true;
    if (request) watch.requests.add(request);
    this.watches.set(threadId, watch);
    this.lastBot = threadId;
    return watch;
  }

  private botFor(said: unknown): ChatOnBot | null | undefined {
    const name = typeof said === "string" ? said.trim() : "";
    if (!name) return this.deps.chief() ?? this.deps.bots()[0];
    return findBot(this.deps.bots(), name) ?? null;
  }

  private unknownBot(said: unknown): string {
    return `Não achei um bot chamado ${String(said)}. Os bots são: ${this.deps.bots().map((bot) => bot.name).join(", ")}.`;
  }

  private tools(auth: RequestAuth): Record<string, (args: Record<string, unknown>) => Promise<string>> {
    return {
      falar_com_bot: async (args) => {
        const bot = this.botFor(args.bot);
        if (!bot) return bot === null ? this.unknownBot(args.bot) : "Ainda não há nenhum bot.";
        const text = String(args.pedido ?? "").trim();
        if (!text) return "Faltou o pedido.";
        const sent = await this.deps.send({ auth, botId: bot.id, threadId: bot.threadId, text });
        this.watch(bot, bot.threadId, args.avisar === true, sent.messageId);
        return sent.queueId ? `${bot.name} está ocupado: o pedido entrou na fila dele.` : `Mandei para ${bot.name}.`;
      },
      novo_chat: async (args) => {
        const modelWord = plainName(String(args.modelo ?? ""));
        const modelBot = modelWord ? this.deps.bots().find((bot) => plainName(bot.model ?? "").includes(modelWord)) : undefined;
        if (modelWord && !modelBot) return `Nenhum bot roda no ${String(args.modelo)} agora. Os modelos são escolhidos em cada bot.`;
        const bot = typeof args.bot === "string" && args.bot.trim() ? this.botFor(args.bot) : modelBot ?? this.botFor("");
        if (!bot) return bot === null ? this.unknownBot(args.bot) : "Ainda não há nenhum bot.";
        const text = String(args.pedido ?? "").trim();
        if (!text) return "Faltou o pedido.";
        const threadId = await this.deps.newChat({ auth, botId: bot.id, ...(modelBot && modelBot.id !== bot.id ? { modelFrom: modelBot.id } : {}) });
        const sent = await this.deps.send({ auth, botId: bot.id, threadId, text });
        this.watch(bot, threadId, true, sent.messageId);
        return `Abri uma conversa nova com ${bot.name}${modelBot ? ` no ${String(args.modelo)}` : ""} e mandei o pedido.`;
      },
      ver_o_que_todos_fazem: async () => {
        const lines = this.deps.bots().slice(0, 30).map((bot) => {
          const activity = this.deps.activity(bot.id, bot.threadId);
          const last = [...this.deps.messages(bot.threadId)].reverse().find((message) => message.role === "user" && message.kind === "text" && message.text);
          const doing = activity === "working" ? "trabalhando" : activity === "waiting" ? "esperando você" : "livre";
          return `${bot.name}: ${doing}${last?.text ? `. Último pedido: ${clip(last.text, 120)}` : ""}`;
        });
        return lines.join("\n") || "Ainda não há nenhum bot.";
      },
      ver_conversa: async (args) => {
        const bot = this.botFor(args.bot);
        if (!bot) return bot === null ? this.unknownBot(args.bot) : "Ainda não há nenhum bot.";
        const recent = this.deps.messages(bot.threadId).filter((message) => message.kind === "text" && message.text).slice(-6);
        if (!recent.length) return `${bot.name} ainda não tem conversa.`;
        return recent.map((message) => `${message.role === "user" ? "Você" : bot.name}: ${clip(message.text ?? "", LOOK_CHARS)}`).join("\n");
      },
      avisar_quando_terminar: async (args) => {
        const named = typeof args.bot === "string" && args.bot.trim() ? this.botFor(args.bot) : undefined;
        if (named === null) return this.unknownBot(args.bot);
        const watch = named ? this.watch(named, named.threadId, true) : this.lastBot ? this.watches.get(this.lastBot) : undefined;
        if (!watch) return "Ainda não mandei nada para nenhum bot.";
        watch.notify = true;
        watch.since = this.now();
        return `Combinado: aviso quando ${watch.botName} terminar, mesmo com a ligação pausada.`;
      },
      responder_pedido: async (args) => {
        // The lock is here, not in the voice: only his own words decide, never the model.
        const decision = spokenConsent(this.lastHeard, "live");
        if (!decision) return "Não ouvi um sim ou não claro. Pergunte de novo e espere ele responder.";
        const named = typeof args.bot === "string" && args.bot.trim() ? this.botFor(args.bot) : undefined;
        const open = [...this.cards.values()].filter((card) => !named || card.threadId === named.threadId || card.botName === named.name);
        if (!open.length) return "Não há pedido de aprovação aberto.";
        if (open.length > 1 && !named) return `Há pedidos de ${open.map((card) => card.botName).join(" e ")}. Pergunte de qual ele está falando.`;
        const card = open[0];
        this.lastHeard = "";
        const result = await this.deps.respond({ auth, threadId: card.threadId, requestId: card.requestId, behavior: decision });
        if (!result.ok) return `Não consegui responder: ${clip(result.error, 160)}`;
        this.cards.delete(card.requestId);
        return decision === "allow" ? `Aprovado. ${card.botName} vai seguir.` : `Recusado. Avisei ${card.botName}.`;
      },
      controlar_ligacao: async (args) => {
        const pause = args.acao !== "encerrar";
        // After the voice's short goodbye.
        setTimeout(() => void this.end(pause), 2_500).unref?.();
        return pause ? "Pausando. Diga tchau em poucas palavras." : "Encerrando. Diga tchau em poucas palavras.";
      },
    };
  }

  private onChange(change: { type: string; threadId?: string; message?: Message }): void {
    if (change.type !== "message" && change.type !== "message.patch") return;
    const threadId = change.threadId;
    const message = change.message;
    if (!threadId || !message || message.role !== "bot") return;
    const watch = this.watches.get(threadId);
    if (!watch) return;
    if (message.kind === "options" && message.card?.requestId) {
      const card = message.card;
      const requestId = card.requestId!;
      const kind = liveCardKind(card);
      // Answered in the chat, or no longer waiting.
      if (!kind) {
        this.cards.delete(requestId);
        return;
      }
      if (this.spoken.has(`card:${requestId}`)) return;
      this.spoken.add(`card:${requestId}`);
      if (kind !== "approval") {
        this.deliver(watch, `${watch.botName} fez uma pergunta no chat dele e espera a resposta por lá.`);
        return;
      }
      this.cards.set(requestId, { requestId, threadId, botName: watch.botName });
      this.deliver(watch, `${watch.botName} pede sua aprovação: ${clip(spokenApprovalPrompt(card), 300)}. Leia para ele e espere ele dizer sim ou não.`);
      return;
    }
    if (message.kind !== "text" || !message.turnTerminal || this.spoken.has(message.id)) return;
    const asked = message.requestMessageId ? watch.requests.has(message.requestMessageId) : watch.requests.size > 0;
    if (!asked && !watch.notify) return;
    this.spoken.add(message.id);
    if (message.requestMessageId) watch.requests.delete(message.requestMessageId);
    this.deliver(watch, `${watch.botName} terminou: ${clip(message.text ?? "", RESULT_CHARS)}`);
    if (!watch.requests.size && !watch.notify) this.watches.delete(threadId);
    else if (!watch.requests.size) watch.notify = false;
  }

  private deliver(watch: Watch, text: string): void {
    if (this.status === "live") return this.say(text);
    this.waiting.push(text);
    if (this.status === "paused" && (watch.notify || this.now() - watch.since <= CHAT_ON_WAKE_MS)) {
      this.wake = true;
      try {
        this.deps.broadcast(this.state());
      } catch {}
    }
  }
}
