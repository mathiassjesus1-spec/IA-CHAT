import { describe, expect, it } from "vitest";
import { nativeCallInfo, nativeWorkInfo, workingBots } from "./native-call";

const off = { botCall: false, botMuted: false, botSpeaking: false, chatOn: false, chatMuted: false, chatSpeaking: false, connecting: false };

describe("nativeCallInfo", () => {
  it("is nothing when no call is on, so the phone lets go of everything", () => {
    expect(nativeCallInfo(off)).toBeNull();
  });

  it("names the bot on its call and follows who speaks", () => {
    expect(nativeCallInfo({ ...off, botCall: true, botName: "Chief", botSpeaking: true })).toEqual({ titulo: "Chief", texto: "Falando", falando: true, mudo: false, chatOn: false });
  });

  it("shows Chat on, and a muted microphone never shows as speaking", () => {
    expect(nativeCallInfo({ ...off, chatOn: true, chatMuted: true, chatSpeaking: true })).toEqual({ titulo: "Chat on", texto: "Microfone desligado", falando: false, mudo: true, chatOn: true });
  });
});

describe("nativeWorkInfo", () => {
  const idle = { name: "Codex", busy: false, activity: "idle", tasks: [{ title: "Loja", busy: false, activity: "idle" }] };

  it("is nothing while no bot works and none just finished", () => {
    expect(nativeWorkInfo(workingBots([idle]), null)).toBeNull();
  });

  it("names the bot working and what it works on, in any of its chats", () => {
    const busy = { name: "Claude", busy: false, activity: "idle", tasks: [{ title: "Chat", busy: false }, { title: "Corrigir a loja", busy: true, activity: "working" }] };
    expect(nativeWorkInfo(workingBots([idle, busy]), null)).toEqual({ titulo: "Claude trabalhando", texto: "Corrigir a loja" });
  });

  it("counts several bots, and puts one asking for approval first", () => {
    const a = { name: "Claude", busy: true };
    const b = { name: "Gemini", busy: true };
    const c = { name: "Codex", busy: true };
    expect(nativeWorkInfo(workingBots([a, b, c]), null)).toEqual({ titulo: "3 robôs trabalhando", texto: "Claude, Gemini e Codex" });
    const asks = { name: "Codex", tasks: [{ title: "Publicar", activity: "waiting-on-you" }] };
    expect(nativeWorkInfo(workingBots([a, asks]), null)).toEqual({ titulo: "Codex pede aprovação", texto: "Publicar" });
  });

  it("says who finished for a moment once nobody works", () => {
    expect(nativeWorkInfo([], "Claude")).toEqual({ titulo: "Claude terminou", texto: "" });
  });
});
