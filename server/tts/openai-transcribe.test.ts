import { describe, expect, it } from "vitest";
import { OPENAI_TRANSCRIBE_MODEL, transcribe } from "./openai-transcribe.ts";

describe("OpenAI dictation", () => {
  it("sends the clip with the transcription model and returns the text", async () => {
    let seen: { url: string; auth: string | null; model: unknown; file: unknown } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      const form = init.body as FormData;
      seen = { url, auth: new Headers(init.headers).get("authorization"), model: form.get("model"), file: form.get("file") };
      return new Response(JSON.stringify({ text: "  olá mundo " }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const text = await transcribe(new Uint8Array([1, 2, 3]), "audio/wav", "sk-test", undefined, fake);
    expect(text).toBe("olá mundo");
    expect(seen!.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(seen!.auth).toBe("Bearer sk-test");
    expect(seen!.model).toBe(OPENAI_TRANSCRIBE_MODEL);
    expect(seen!.file).toBeInstanceOf(Blob);
  });

  it("says plainly when the key is refused, without the key", async () => {
    const fake = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    await expect(transcribe(new Uint8Array([1]), "audio/wav", "sk-secret", undefined, fake)).rejects.toThrow(/refused the key/);
    await expect(transcribe(new Uint8Array([1]), "audio/wav", "sk-secret", undefined, fake)).rejects.not.toThrow(/sk-secret/);
  });
});
