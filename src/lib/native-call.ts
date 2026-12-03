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
}

export interface NativeCallInfo {
  titulo: string;
  texto: string;
  falando: boolean;
  mudo: boolean;
  chatOn: boolean;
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
}): NativeCallInfo | null {
  if (input.botCall) {
    const muted = input.botMuted;
    return { titulo: input.botName?.trim() || "Ligação", texto: state(input.connecting, muted, input.botSpeaking), falando: input.botSpeaking && !muted, mudo: muted, chatOn: false };
  }
  if (input.chatOn) {
    const muted = input.chatMuted;
    return { titulo: "Chat on", texto: state(input.connecting, muted, input.chatSpeaking), falando: input.chatSpeaking && !muted, mudo: muted, chatOn: true };
  }
  return null;
}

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

/** What the island shows while no call is on: who works, who asks for approval, or who just finished. */
export function nativeWorkInfo(working: ReturnType<typeof workingBots>, finished: string | null): NativeWorkInfo | null {
  const first = working[0];
  if (first?.asks) return { titulo: `${first.name} pede aprovação`, texto: first.task || "Abra para responder" };
  if (working.length === 1) return { titulo: `${first.name} trabalhando`, texto: first.task };
  if (working.length > 1) return { titulo: `${working.length} robôs trabalhando`, texto: names(working.map((bot) => bot.name)) };
  return finished ? { titulo: `${finished} terminou`, texto: "" } : null;
}

function names(list: string[]): string {
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} e ${list.at(-1)}`;
}

/**
 * What the PC island shows: the call on now (with Mute and Hang up, or Pause for Chat on), else a bot asking (with Open),
 * working or just finished. `since` is when what it shows began, for its timer.
 */
export function pcIslandState(call: NativeCallInfo | null, work: NativeWorkInfo | null, asks: boolean, since: number, rosto?: string | null): PcIslandState | null {
  const face = rosto ? { rosto } : {};
  if (call) {
    return {
      ...face,
      titulo: call.titulo,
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
  const done = work.titulo.endsWith(" terminou");
  return { ...face, titulo: work.titulo, texto: work.texto, desde: done ? 0 : since, trabalhando: !asks && !done, falando: false, botoes: asks ? [{ acao: "abrir", rotulo: "Abrir" }] : [] };
}

export const NATIVE_ACTION_EVENT = "iachat-nativo";
