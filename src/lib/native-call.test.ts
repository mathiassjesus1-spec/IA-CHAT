import { describe, expect, it } from "vitest";
import { islandFaces, nativeCallInfo, nativeWorkInfo, pcIslandState, workingBots } from "./native-call";

const off = { botCall: false, botMuted: false, botSpeaking: false, chatOn: false, chatMuted: false, chatSpeaking: false, connecting: false };

describe("nativeCallInfo", () => {
  it("is nothing when no call is on, so the phone lets go of everything", () => {
    expect(nativeCallInfo(off)).toBeNull();
  });

  it("names the bot on its call and follows who speaks", () => {
    expect(nativeCallInfo({ ...off, botCall: true, botName: "Chief", botSpeaking: true })).toEqual({ titulo: "Chief", texto: "Falando", falando: true, mudo: false, chatOn: false, curto: "Falando" });
  });

  it("shows Chat on, and a muted microphone never shows as speaking", () => {
    expect(nativeCallInfo({ ...off, chatOn: true, chatMuted: true, chatSpeaking: true })).toEqual({ titulo: "Chat on", texto: "Microfone desligado", falando: false, mudo: true, chatOn: true, curto: "Mudo" });
  });
});

describe("nativeWorkInfo", () => {
  const idle = { name: "Codex", busy: false, activity: "idle", tasks: [{ title: "Loja", busy: false, activity: "idle" }] };

  it("is nothing while no bot works and none just finished", () => {
    expect(nativeWorkInfo(workingBots([idle]), null)).toBeNull();
  });

  it("names the bot working and what it works on, in any of its chats", () => {
    const busy = { name: "Claude", busy: false, activity: "idle", tasks: [{ title: "Chat", busy: false }, { title: "Corrigir a loja", busy: true, activity: "working" }] };
    expect(nativeWorkInfo(workingBots([idle, busy]), null)).toEqual({ titulo: "Claude trabalhando", texto: "Corrigir a loja", nome: "Claude", curto: "Trabalhando" });
  });

  it("counts several bots, and puts one asking for approval first", () => {
    const a = { name: "Claude", busy: true };
    const b = { name: "Gemini", busy: true };
    const c = { name: "Codex", busy: true };
    expect(nativeWorkInfo(workingBots([a, b, c]), null)).toEqual({ titulo: "3 robôs trabalhando", texto: "Claude, Gemini e Codex", nome: "3 robôs", curto: "Trabalhando" });
    const asks = { name: "Codex", tasks: [{ title: "Publicar", activity: "waiting-on-you" }] };
    expect(nativeWorkInfo(workingBots([a, asks]), null)).toEqual({ titulo: "Codex pede aprovação", texto: "Publicar", nome: "Codex", curto: "Aprovação" });
  });

  it("says who finished for a moment once nobody works", () => {
    expect(nativeWorkInfo([], "Claude")).toEqual({ titulo: "Claude terminou", texto: "", nome: "Claude", curto: "Terminou" });
  });
});

describe("pcIslandState", () => {
  it("shows the call with Mute and Pause for Chat on, Hang up for a bot", () => {
    const chat = pcIslandState({ titulo: "Chat on", texto: "Ouvindo", falando: true, mudo: false, chatOn: true, curto: "Ouvindo" }, null, false, 7);
    expect(chat).toEqual({ titulo: "Chat on", nome: "Chat on", selo: "Ouvindo", tipo: "chamada", texto: "Ouvindo", desde: 7, trabalhando: false, falando: true, botoes: [{ acao: "mudo", rotulo: "Mudo" }, { acao: "desligar", rotulo: "Pausar" }] });
    const bot = pcIslandState({ titulo: "Pepper", texto: "Microfone desligado", falando: false, mudo: true, chatOn: false, curto: "Mudo" }, { titulo: "x trabalhando", texto: "", nome: "x", curto: "Trabalhando" }, false, 7);
    expect(bot).toMatchObject({ nome: "Pepper", selo: "Mudo", tipo: "mudo" });
    expect(bot?.botoes).toEqual([{ acao: "mudo", rotulo: "Ativar" }, { acao: "desligar", rotulo: "Desligar" }]);
  });
  it("shows work, an approval with Abrir, and a finish with no timer", () => {
    expect(pcIslandState(null, { titulo: "Pepper trabalhando", texto: "Tema", nome: "Pepper", curto: "Trabalhando" }, false, 9)).toMatchObject({ nome: "Pepper", selo: "Trabalhando", tipo: "trabalhando", trabalhando: true, desde: 9, botoes: [] });
    expect(pcIslandState(null, { titulo: "Pepper pede aprovação", texto: "Abra para responder", nome: "Pepper", curto: "Aprovação" }, true, 9)).toMatchObject({ tipo: "aprovacao", trabalhando: false, botoes: [{ acao: "abrir", rotulo: "Abrir" }] });
    expect(pcIslandState(null, { titulo: "Pepper terminou", texto: "", nome: "Pepper", curto: "Terminou" }, false, 9)).toMatchObject({ tipo: "pronto", trabalhando: false, desde: 0, botoes: [] });
    expect(pcIslandState(null, null, false, 9)).toBeNull();
  });
});

describe("the bots on the islands during Chat on", () => {
  it("says who Chat on set to work, next to what the voice is doing", () => {
    const base = { botCall: false, botMuted: false, botSpeaking: false, chatOn: true, chatMuted: false, chatSpeaking: false, connecting: false };
    expect(nativeCallInfo({ ...base, working: ["Tecnoa", "Pepper"] })?.texto).toBe("Ouvindo · Tecnoa e Pepper trabalhando");
    expect(nativeCallInfo({ ...base, working: ["a", "b", "c", "d"] })?.texto).toBe("Ouvindo · 4 robôs trabalhando");
    expect(nativeCallInfo({ ...base, working: [] })?.texto).toBe("Ouvindo");
  });

  it("shows only who is really there (ChatGroup's lesson): the bots working first, then the chief who answers Chat on", () => {
    expect(islandFaces({ chatOn: true, working: ["tecnoa"], chief: "boss" })).toEqual([{ id: "tecnoa", working: true }, { id: "boss", working: false }]);
    expect(islandFaces({ chatOn: true, working: [], chief: "boss" })).toEqual([{ id: "boss", working: false }]);
    expect(islandFaces({ chatOn: true, working: ["a", "b", "c", "d"], chief: "boss" })).toHaveLength(3);
    expect(islandFaces({ callBot: "pepper", chatOn: false, working: ["tecnoa"], chief: "boss" })).toEqual([{ id: "pepper", working: false }]);
    expect(islandFaces({ chatOn: false, working: [], finished: "tecnoa", chief: "boss" })).toEqual([{ id: "tecnoa", working: false }]);
  });

  it("sends the PC island several faces only when there are several", () => {
    const call = nativeCallInfo({ botCall: false, botMuted: false, botSpeaking: false, chatOn: true, chatMuted: false, chatSpeaking: false, connecting: false });
    const faces = [{ rosto: "data:image/png;base64,A", trabalhando: true }, { rosto: "data:image/png;base64,B", trabalhando: false }];
    expect(pcIslandState(call, null, false, 1, faces[0]!.rosto, faces)?.bichos).toEqual(faces);
    expect(pcIslandState(call, null, false, 1, faces[0]!.rosto, faces.slice(0, 1))?.bichos).toBeUndefined();
  });
});
