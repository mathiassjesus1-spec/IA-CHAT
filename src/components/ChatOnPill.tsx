import { useEffect, useState } from "react";
import { Ear } from "lucide-react";
import { AudioLines, Mic, MicOff, Pause, Play, X } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { claimWake, endChatOn, pauseChatOn, setChatOnMuted, startChatOn, useChatOn, watchChatOn } from "@/lib/chat-on";
import { isLiveCallRunning, startLiveCall, useLiveMedia } from "@/lib/live-call-media";
import { setWakeEnabled, updateWake, useWake, type WakeBot, type WakeHit, type WakeStatus } from "@/lib/voice-wake";
import { useStoreSelector } from "@/state/store-select";
import type { LiveProvider } from "../../shared/wire";

type CallableBot = WakeBot & { provider?: LiveProvider };
const sameBots = (a: CallableBot[], b: CallableBot[]) => a.length === b.length
  && a.every((bot, index) => bot.id === b[index].id && bot.name === b[index].name && bot.threadId === b[index].threadId && bot.provider === b[index].provider);

/** The separate voice (server/chat-on.ts): a small button while off, the caption and controls while on. */
export function ChatOnPill({ iconOnly = false }: { iconOnly?: boolean }) {
  const chat = useChatOn();
  const media = useLiveMedia();
  const wake = useWake();
  const bots = useStoreSelector((state) => state.bots.map((bot): CallableBot => ({ id: bot.id, name: bot.name, threadId: bot.threadId, provider: bot.liveOverride?.provider })), sameBots);
  const provider = useStoreSelector((state) => state.config?.live?.provider);
  const [otherDevice, setOtherDevice] = useState(false);
  useEffect(() => watchChatOn(), []);
  useEffect(() => {
    if (!otherDevice) return;
    const timer = setTimeout(() => setOtherDevice(false), 6_000);
    return () => clearTimeout(timer);
  }, [otherDevice]);
  const botCall = isLiveCallRunning(media.phase);
  const chatBusy = chat.phase === "live" || chat.phase === "starting";
  useEffect(() => {
    // "Chat on" only for whoever may use it; a bot's name works for anyone who can call.
    // When the PC and the phone both heard it, only the one that heard it clearest answers.
    const onHit = async (hit: WakeHit, score: number) => {
      if (hit.kind === "chat" && !chat.available) return;
      if (!(await claimWake(score))) return setOtherDevice(true);
      if (hit.kind === "chat") return void startChatOn();
      const bot = bots.find((candidate) => candidate.id === hit.botId);
      void startLiveCall({ botId: hit.botId, threadId: hit.threadId, provider: bot?.provider ?? provider });
    };
    // Chat on running on another device counts as busy here: this device lets go of the microphone meanwhile.
    updateWake({ bots, busy: botCall || chatBusy || chat.elsewhere, onHit: (hit, score) => void onHit(hit, score) });
  }, [bots, provider, botCall, chatBusy, chat.available, chat.elsewhere]);
  if (!chat.available) return null;
  const round = "flex shrink-0 items-center justify-center rounded-full p-1.5";
  const on = chat.phase === "live" || chat.phase === "starting";

  if (!on && chat.phase !== "paused") {
    if (botCall) return null;
    return (
      <div className="mx-2 mb-2 flex flex-col gap-1">
        <div className={cn("flex gap-1", iconOnly ? "flex-col items-center" : "items-center")}>
          <button
            type="button"
            onClick={() => void startChatOn()}
            title={t("chatOn.startHint")}
            aria-label={t("chatOn.start")}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-hairline/50 bg-panel text-[13px] text-ink-secondary transition hover:border-accent/50 hover:text-ink",
              iconOnly ? "justify-center p-2" : "px-2.5 py-1.5",
            )}
          >
            <AudioLines className="size-4 text-accent" />
            {!iconOnly && <span className="truncate">{t("chatOn.start")}</span>}
          </button>
          <button
            type="button"
            aria-pressed={wake.enabled}
            aria-label={t("chatOn.wakeSetting")}
            title={`${t("chatOn.wakeSetting")}. ${t("chatOn.wakeHint")}`}
            onClick={() => setWakeEnabled(!wake.enabled)}
            className={cn(
              "flex shrink-0 items-center justify-center rounded-xl border p-2 transition",
              wake.enabled ? "border-accent/60 bg-accent/15 text-accent" : "border-hairline/50 bg-panel text-ink-tertiary hover:text-ink",
            )}
          >
            <Ear className={cn("size-4", wake.status === "loading" && "animate-pulse")} />
          </button>
        </div>
        {chat.notice && !iconOnly && <p className="px-1 text-[11px] text-danger">{chat.notice}</p>}
        {wake.enabled && !wake.notice && !iconOnly && <p className="truncate px-1 text-[11px] text-ink-tertiary" aria-live="polite">{wakeLine(wake.status, wake.heard, chat.elsewhere, otherDevice)}</p>}
        {wake.notice && !iconOnly && <p className="px-1 text-[11px] text-danger">{t(wake.notice === "mic" ? "chatOn.wake.mic" : wake.notice === "model" ? "chatOn.wake.model" : "chatOn.wake.failed")}</p>}
      </div>
    );
  }

  const bars = <VoiceBars on={on} speaking={chat.speaking} />;
  const status = chat.phase === "starting" ? t("chatOn.connecting") : chat.phase === "paused" ? t("chatOn.paused") : t("chatOn.live");
  const muteLabel = chat.muted ? t("call.live.unmute") : t("call.live.mute");
  const mute = on && (
    <button
      type="button"
      aria-label={muteLabel}
      aria-pressed={chat.muted}
      title={muteLabel}
      onClick={() => setChatOnMuted(!chat.muted)}
      className={cn(round, chat.muted ? "bg-raised text-ink" : "text-ink-secondary hover:text-ink")}
    >
      {chat.muted ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
    </button>
  );
  const pauseOrGo = chat.phase === "paused" ? (
    <button type="button" disabled={botCall} aria-label={t("chatOn.resume")} title={botCall ? t("chatOn.busyCall") : t("chatOn.resume")} onClick={() => void startChatOn()} className={cn(round, "text-accent hover:bg-raised disabled:opacity-50")}>
      <Play className="size-3.5" />
    </button>
  ) : (
    <button type="button" disabled={chat.phase === "starting"} aria-label={t("chatOn.pause")} title={t("chatOn.pauseHint")} onClick={() => void pauseChatOn()} className={cn(round, "text-ink-secondary hover:text-ink disabled:opacity-50")}>
      <Pause className="size-3.5" />
    </button>
  );
  const end = (
    <button type="button" aria-label={t("chatOn.end")} title={t("chatOn.end")} onClick={() => void endChatOn()} className={cn(round, "text-ink-secondary hover:bg-danger hover:text-white")}>
      <X className="size-3.5" />
    </button>
  );

  if (iconOnly) {
    return (
      <div className="mx-2 mb-2 flex flex-col items-center gap-1 rounded-xl border border-accent/40 bg-panel py-1.5" title={status}>
        <span className="relative p-1.5">{bars}</span>
        {mute}
        {pauseOrGo}
        {end}
      </div>
    );
  }
  const line = chat.caption || chat.heard;
  return (
    <div className="mx-2 mb-2 rounded-xl border border-accent/40 bg-panel px-2 py-1.5 text-[13px] text-ink">
      <div className="flex items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {bars}
          <span className="truncate">{status}</span>
          {chat.waiting > 0 && <span className="shrink-0 rounded-full bg-raised px-1.5 text-[11px] text-ink-secondary">{t("chatOn.waiting", { count: chat.waiting })}</span>}
        </div>
        {mute}
        {pauseOrGo}
        {end}
      </div>
      {on && line && <p className={cn("mt-1 line-clamp-2 text-[12px]", chat.caption ? "text-ink-secondary" : "italic text-ink-tertiary")}>{line}</p>}
      {chat.notice && <p className="mt-1 text-[11px] text-danger">{chat.notice}</p>}
    </div>
  );
}

function wakeLine(status: WakeStatus, heard: string, elsewhere: boolean, otherDevice: boolean): string {
  if (otherDevice) return t("chatOn.wake.otherDevice");
  if (elsewhere) return t("chatOn.wake.elsewhere");
  if (status === "loading") return t("chatOn.wake.loading");
  if (status === "resting") return t("chatOn.wake.resting");
  if (status === "listening") return heard ? t("chatOn.wake.heard", { text: heard.slice(0, 40) }) : t("chatOn.wake.listening");
  return t("chatOn.wake.listening");
}

/** The Chat on icon, alive: its bars move while it is on and quicken while the voice speaks. */
function VoiceBars({ on, speaking }: { on: boolean; speaking: boolean }) {
  return (
    <span className={cn("voice-bars shrink-0", on ? "text-accent" : "text-ink-tertiary")} data-on={on} data-speaking={on && speaking} aria-hidden>
      <span /><span /><span /><span />
    </span>
  );
}
