import { describe, expect, it } from "vitest";
import { nativeCallInfo } from "./native-call";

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
