import { useEffect, useRef, useState } from "react";
import { pauseChatOn, setChatOnMuted, useChatOn } from "@/lib/chat-on";
import { hangUpLiveCall, isLiveCallRunning, setLiveMuted, useLiveMedia } from "@/lib/live-call-media";
import { NATIVE_ACTION_EVENT, nativeBridge, nativeCallInfo, nativeWorkInfo, pcIslandState, workingBots } from "@/lib/native-call";
import { setWakeEnabled, useWake } from "@/lib/voice-wake";
import { useStoreSelector } from "@/state/store-select";
import { faceFromElement } from "@/lib/bot-face";
import { BotAvatar } from "./Avatar";

const SPEAKING_HOLD_MS = 1_200;
/** How long "X terminou" stays on the island; it also keeps the page up while a finished result wakes Chat on. */
const FINISHED_MS = 12_000;
const WORK_OFF_MS = 1_500;

/** Tells the Android app about the call on now, so it stays alive with the screen off and shows on the island. */
export function NativeCallBridge() {
  const media = useLiveMedia();
  const chat = useChatOn();
  const botCall = isLiveCallRunning(media.phase);
  const botName = useStoreSelector((state) => (botCall ? state.bots.find((bot) => bot.id === media.botId)?.name : undefined));
  // A bot call has no "speaking" event of its own here: its caption growing means the voice is talking.
  const [botSpeaking, setBotSpeaking] = useState(false);
  const lastCaption = useRef("");
  useEffect(() => {
    if (!botCall || media.caption === lastCaption.current) return;
    lastCaption.current = media.caption;
    if (!media.caption) return;
    setBotSpeaking(true);
    const timer = setTimeout(() => setBotSpeaking(false), SPEAKING_HOLD_MS);
    return () => clearTimeout(timer);
  }, [botCall, media.caption]);

  const chatOn = chat.phase === "live" || chat.phase === "starting";
  const info = nativeCallInfo({
    botCall,
    botName,
    botMuted: media.muted,
    botSpeaking,
    chatOn,
    chatMuted: chat.muted,
    chatSpeaking: chat.speaking,
    connecting: botCall ? media.phase === "starting" : chat.phase === "starting",
  });
  const json = info ? JSON.stringify(info) : null;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge || json === sent.current) return;
    sent.current = json;
    try {
      if (json) bridge.ligacao(json);
      else bridge.fim();
    } catch {}
  }, [json]);

  // The ear on: the phone keeps the page listening with the screen off and the window closed. It follows the switch, not
  // the moment: a call pausing the listening must not make the phone let go of the page.
  const wake = useWake();
  const listening = wake.enabled && wake.status !== "failed";
  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge?.ouvindo) return;
    try {
      bridge.ouvindo(listening);
    } catch {}
  }, [listening]);

  // A bot working shows on the island too, with no call, and keeps the page up with the window closed.
  const workingKey = useStoreSelector((state) => JSON.stringify(workingBots(state.bots)));
  const [finished, setFinished] = useState<{ id: string; name: string } | null>(null);
  const before = useRef<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    const now = (JSON.parse(workingKey) as ReturnType<typeof workingBots>).map((bot) => ({ id: bot.id, name: bot.name }));
    const gone = before.current.filter((bot) => !now.some((one) => one.name === bot.name));
    before.current = now;
    if (now.length) setFinished(null);
    else if (gone.length) setFinished(gone.at(-1)!);
  }, [workingKey]);
  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => setFinished(null), FINISHED_MS);
    return () => clearTimeout(timer);
  }, [finished]);
  const work = nativeWorkInfo(JSON.parse(workingKey) as ReturnType<typeof workingBots>, finished?.name ?? null);
  const workJson = work ? JSON.stringify(work) : "";

  // Whose face the islands show (ChatGroup's lesson: the bot's own face, never a generic one): the bot on the call,
  // the chief of staff for Chat on, else the bot working, asking or just done.
  const workingNow = JSON.parse(workingKey) as ReturnType<typeof workingBots>;
  const faceId = botCall ? media.botId : chatOn ? "chief" : workingNow[0]?.id || finished?.id || "";
  const faceBot = useStoreSelector((state) => (faceId === "chief" ? state.bots.find((bot) => bot.chiefOfStaff) ?? state.bots[0] : faceId ? state.bots.find((bot) => bot.id === faceId) : undefined));
  const faceKey = faceBot ? JSON.stringify([faceBot.id, faceBot.color, faceBot.avatarUrl ?? null, faceBot.avatarCrop ?? null, faceBot.mascotBody ?? null, faceBot.mascotFaceColor ?? null, faceBot.mascotBodyColor ?? null, faceBot.mascotMaterial ?? null]) : "";
  const faceHost = useRef<HTMLSpanElement>(null);
  const [face, setFace] = useState<{ key: string; png: string } | null>(null);
  useEffect(() => {
    if (!faceKey) return;
    let live = true;
    // After the hidden avatar below has drawn.
    const timer = setTimeout(() => void faceFromElement(faceHost.current).then((png) => { if (live && png) setFace({ key: faceKey, png }); }), 60);
    return () => { live = false; clearTimeout(timer); };
  }, [faceKey]);
  // Between "working" and "finished" nobody is shown for a moment: the last face stays, so the island doesn't flicker.
  const lastFace = useRef<{ key: string; png: string } | null>(null);
  if (face && face.key === faceKey) lastFace.current = face;
  const shown = faceKey ? (face && face.key === faceKey ? face : null) : lastFace.current;
  const facePng = shown?.png ?? null;
  const faceShownKey = shown?.key ?? "";
  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge?.rosto) return;
    const send = () => {
      try {
        bridge.rosto!(facePng ? facePng.slice(facePng.indexOf(",") + 1) : "", facePng ? faceName(faceShownKey) : "");
      } catch {}
    };
    if (facePng) return send();
    const timer = setTimeout(send, WORK_OFF_MS);
    return () => clearTimeout(timer);
  }, [facePng, faceShownKey]);
  useEffect(() => {
    const bridge = nativeBridge();
    if (!bridge?.trabalho) return;
    const send = () => {
      try {
        bridge.trabalho!(workJson);
      } catch {}
    };
    // "Nobody works" waits a moment: between "working" and "finished" it would make the phone drop the island and the page.
    if (workJson) return send();
    const timer = setTimeout(send, WORK_OFF_MS);
    return () => clearTimeout(timer);
  }, [workJson]);

  // The PC app's island: the same call or work, at the top of the monitor he picked. Its timer counts from when what it
  // shows began.
  const asks = workingNow[0]?.asks === true;
  const pcKind = info ? `call:${info.chatOn}` : work ? `work:${work.titulo}` : "";
  const pcSince = useRef({ kind: "", at: 0 });
  if (pcSince.current.kind !== pcKind) pcSince.current = { kind: pcKind, at: Date.now() };
  const pcState = pcIslandState(info, work, asks, pcSince.current.at, facePng);
  const pcJson = pcState ? JSON.stringify(pcState) : "";
  useEffect(() => {
    const ilha = window.ogb?.ilhaPc;
    if (!ilha) return;
    const send = () => void ilha.mostrar(pcJson ? (JSON.parse(pcJson) as PcIslandState) : null).catch(() => undefined);
    if (pcJson) return send();
    const timer = setTimeout(send, WORK_OFF_MS);
    return () => clearTimeout(timer);
  }, [pcJson]);
  useEffect(() => window.ogb?.ilhaPc?.onAcao((acao) => window.dispatchEvent(new CustomEvent(NATIVE_ACTION_EVENT, { detail: acao }))), []);

  // Mute and Hang up tapped on the island.
  const latest = useRef({ botCall, chatOn, botMuted: media.muted, chatMuted: chat.muted });
  latest.current = { botCall, chatOn, botMuted: media.muted, chatMuted: chat.muted };
  useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<unknown>).detail;
      const now = latest.current;
      if (action === "mudo") {
        if (now.botCall) setLiveMuted(!now.botMuted);
        else if (now.chatOn) setChatOnMuted(!now.chatMuted);
      } else if (action === "parar-escuta") {
        setWakeEnabled(false);
      } else if (action === "desligar") {
        if (now.botCall) void hangUpLiveCall();
        else if (now.chatOn) void pauseChatOn();
      }
    };
    window.addEventListener(NATIVE_ACTION_EVENT, onAction);
    return () => window.removeEventListener(NATIVE_ACTION_EVENT, onAction);
  }, []);
  // The face is drawn by the app's own avatar, unseen (on screen, so its frame clock draws the eyes), and copied into a
  // picture for the islands.
  return faceBot ? <span ref={faceHost} aria-hidden="true" style={{ position: "fixed", left: 0, top: 0, width: 96, height: 96, opacity: 0, pointerEvents: "none", zIndex: -1 }}><BotAvatar bot={faceBot} size={96} animated={false} /></span> : null;
}

/** A picture name unique to this face, as the phone's island needs (ZhuLi: one name per image). */
function faceName(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return `rosto_${(hash >>> 0).toString(36)}`;
}
