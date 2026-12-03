import { describe, expect, it } from "vitest";
import { cleanWhisperText, localWhisper, transcribe } from "./local-whisper.ts";

describe("local whisper", () => {
  it("is found only when the program and the model are both installed", () => {
    const env = { OMB_WHISPER_DIR: "/w" } as NodeJS.ProcessEnv;
    expect(localWhisper(env, () => true)).toEqual({ bin: "/w/whisper-cli", model: "/w/ggml-model.bin" });
    expect(localWhisper(env, (path) => path.endsWith("whisper-cli"))).toBeNull();
  });

  it("drops tags and phantom phrases Whisper writes for silence", () => {
    expect(cleanWhisperText(" [BLANK_AUDIO]\n")).toBe("");
    expect(cleanWhisperText("Legendas pela comunidade Amara.org")).toBe("");
    expect(cleanWhisperText("Obrigado.")).toBe("");
    expect(cleanWhisperText(" Abre o chat do Chief (música)\n e manda o resumo ")).toBe("Abre o chat do Chief e manda o resumo");
  });

  it("runs the program once per clip, in Portuguese, and returns what it heard", async () => {
    let seen: string[] = [];
    const text = await transcribe(new Uint8Array([1, 2, 3]), { bin: "/w/whisper-cli", model: "/w/ggml-model.bin" }, undefined, async (bin, args) => {
      seen = [bin, ...args];
      return { code: 0, stdout: " Oi, tudo bem?\n" };
    });
    expect(text).toBe("Oi, tudo bem?");
    expect(seen.slice(0, 3)).toEqual(["/w/whisper-cli", "-m", "/w/ggml-model.bin"]);
    expect(seen).toContain("pt");
    expect(seen).toContain("-nt");
  });

  it("fails with a plain message when the program fails", async () => {
    await expect(transcribe(new Uint8Array([1]), { bin: "b", model: "m" }, undefined, async () => ({ code: 1, stdout: "" })))
      .rejects.toThrow("The server's Whisper could not hear the clip");
  });
});
