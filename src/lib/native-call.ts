// The Android app (mobile/android) keeps a call alive with the screen off and shows it on the phone's island. The page
// tells it when a call (a bot's or Chat on) opens, changes and ends; the island's Mute and Hang up come back as the
// "iachat-nativo" event. In a browser there is no bridge and nothing here runs.

export interface NativeCallBridge {
  ligacao(json: string): void;
  fim(): void;
  /** Older apps don't have it. */
  ouvindo?(on: boolean): void;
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

export const NATIVE_ACTION_EVENT = "iachat-nativo";
