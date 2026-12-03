// The Android app (mobile/android) keeps a call alive with the screen off and shows it on the phone's island. The page
// tells it when a call (a bot's or Chat on) opens, changes and ends; the island's Mute and Hang up come back as the
// "iachat-nativo" event. In a browser there is no bridge and nothing here runs.

export interface NativeCallBridge {
  ligacao(json: string): void;
  fim(): void;
  /** Older apps don't have it. */
  ouvindo?(on: boolean): void;
  /** A bot's work on the island ({"titulo","texto"}), or "" for none. Apps before 0.3.1 don't have it. */
  trabalho?(json: string): void;
  /** The bot's face for the island: a PNG in base64 and a name unique to that picture ("" clears it). Apps before 0.3.2 don't have it. */
  rosto?(base64: string, chave: string): void;
}

export interface WorkBot {
  id?: string;
  name: string;
  busy?: boolean;
  activity?: string;
  tasks?: ReadonlyArray<{ title?: string; busy?: boolean; activity?: string }>;
}

export interface NativeWorkInfo {
  titulo: string;
  texto: string;
  /** The short name the small island shows: the bot, or "3 robôs". */
  nome: string;
  /** One word for the state, beside the face: "Trabalhando", "Aprovação", "Terminou". */
  curto: string;
}

export interface NativeCallInfo {
  titulo: string;
  texto: string;
  falando: boolean;
  mudo: boolean;
  chatOn: boolean;
  /** One word for the state, beside the face: "Ouvindo", "Falando", "Mudo", "Conectando". */
  curto: string;
}

export function nativeBridge(): NativeCallBridge | null {
  const bridge = (globalThis as { IaChatNativo?: Partial<NativeCallBridge> }).IaChatNativo;
  return bridge && typeof bridge.ligacao === "function" && typeof bridge.fim === "function" ? (bridge as NativeCallBridge) : null;
}

/** What the island shows for the call that is on now, or null when none is (a paused Chat on counts as off). */
export function nativeCallInfo(input: {
  botCall: boolean;
  botName?: string;
  botMuted: boolean;
  botSpeaking: boolean;
  chatOn: boolean;
  chatMuted: boolean;
  chatSpeaking: boolean;
  connecting: boolean;
  /** The bots working now (their names): Chat on shows who it set to work. */
  working?: readonly string[];
}): NativeCallInfo | null {
  if (input.botCall) {
    const muted = input.botMuted;
    const now = state(input.connecting, muted, input.botSpeaking);
    return { titulo: input.botName?.trim() || "Ligação", texto: now, falando: input.botSpeaking && !muted, mudo: muted, chatOn: false, curto: short(now) };
  }
  if (input.chatOn) {
    const muted = input.chatMuted;
    const now = state(input.connecting, muted, input.chatSpeaking);
    const working = (input.working ?? []).filter(Boolean);
    const texto = working.length ? `${now} · ${working.length > 3 ? `${working.length} robôs` : names([...working])} trabalhando` : now;
    return { titulo: "Chat on", texto, falando: input.chatSpeaking && !muted, mudo: muted, chatOn: true, curto: short(now) };
  }
  return null;
}

const short = (now: string) => (now === "Microfone desligado" ? "Mudo" : now);

function state(connecting: boolean, muted: boolean, speaking: boolean): string {
  if (connecting) return "Conectando";
  if (muted) return "Microfone desligado";
  return speaking ? "Falando" : "Ouvindo";
}

/** The bots working now, each with what it works on; a bot waiting for his approval comes first. */
export function workingBots(bots: readonly WorkBot[]): Array<{ id: string; name: string; task: string; asks: boolean }> {
  const out: Array<{ id: string; name: string; task: string; asks: boolean }> = [];
  for (const bot of bots) {
    const tasks = bot.tasks ?? [];
    const asking = bot.activity === "waiting-on-you" || tasks.some((task) => task.activity === "waiting-on-you");
    const task = tasks.find((one) => one.activity === "waiting-on-you") ?? tasks.find((one) => one.busy || one.activity === "working");
    if (!asking && !bot.busy && !task) continue;
    out.push({ id: bot.id ?? "", name: bot.name.trim() || "Bot", task: task?.title?.trim() ?? "", asks: asking });
  }
  return out.sort((a, b) => Number(b.asks) - Number(a.asks));
}

/** Whose faces the islands show, at most 3, ChatGroup's way (each bot's own face, only who is really there): the bot on
 * the call; the bots working (they jump); for Chat on the chief who answers it after them; else the one just done. The
 * phone's island holds one picture: the first. */
export function islandFaces(input: { callBot?: string | null; chatOn: boolean; working: readonly string[]; finished?: string | null; chief?: string | null }): Array<{ id: string; working: boolean }> {
  if (input.callBot) return [{ id: input.callBot, working: false }];
  const out: Array<{ id: string; working: boolean }> = [];
  const add = (id: string | null | undefined, working: boolean) => { if (id && out.length < 3 && !out.some((one) => one.id === id)) out.push({ id, working }); };
  for (const id of input.working) add(id, true);
  if (input.chatOn) add(input.chief, false);
  else if (!out.length) add(input.finished, false);
  return out;
}

/** What the island shows while no call is on: who works, who asks for approval, or who just finished. */
export function nativeWorkInfo(working: ReturnType<typeof workingBots>, finished: string | null): NativeWorkInfo | null {
  const first = working[0];
  if (first?.asks) return { titulo: `${first.name} pede aprovação`, texto: first.task || "Abra para responder", nome: first.name, curto: "Aprovação" };
  if (working.length === 1) return { titulo: `${first.name} trabalhando`, texto: first.task, nome: first.name, curto: "Trabalhando" };
  if (working.length > 1) return { titulo: `${working.length} robôs trabalhando`, texto: names(working.map((bot) => bot.name)), nome: `${working.length} robôs`, curto: "Trabalhando" };
  return finished ? { titulo: `${finished} terminou`, texto: "", nome: finished, curto: "Terminou" } : null;
}

function names(list: string[]): string {
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} e ${list.at(-1)}`;
}

/**
 * What the PC island shows: the call on now (with Mute and Hang up, or Pause for Chat on), else a bot asking (with Open),
 * working or just finished. `since` is when what it shows began, for its timer.
 */
export function pcIslandState(call: NativeCallInfo | null, work: NativeWorkInfo | null, asks: boolean, since: number, rosto?: string | null, bichos?: ReadonlyArray<{ rosto: string; trabalhando: boolean }>): PcIslandState | null {
  // Several bots (Chat on and the bots it set to work, or a few working at once) show side by side, ChatGroup's stack.
  const face = { ...(rosto ? { rosto } : {}), ...(bichos && bichos.length > 1 ? { bichos: bichos.slice(0, 3) } : {}) };
  if (call) {
    return {
      ...face,
      titulo: call.titulo,
      nome: call.titulo,
      selo: call.curto,
      tipo: call.mudo ? "mudo" : "chamada",
      texto: call.texto,
      desde: since,
      trabalhando: false,
      falando: call.falando,
      botoes: [
        { acao: "mudo", rotulo: call.mudo ? "Ativar" : "Mudo" },
        { acao: "desligar", rotulo: call.chatOn ? "Pausar" : "Desligar" },
      ],
    };
  }
  if (!work) return null;
  const done = work.curto === "Terminou";
  return { ...face, titulo: work.titulo, nome: work.nome, selo: work.curto, tipo: asks ? "aprovacao" : done ? "pronto" : "trabalhando", texto: work.texto, desde: done ? 0 : since, trabalhando: !asks && !done, falando: false, botoes: asks ? [{ acao: "abrir", rotulo: "Abrir" }] : [] };
}

export const NATIVE_ACTION_EVENT = "iachat-nativo";
