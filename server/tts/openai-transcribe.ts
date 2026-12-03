// Dictation through the person's own OpenAI key, for a page with no other way to hear (a phone, a browser, the desktop
// app on another server): the page records a clip and the harness sends it to OpenAI's transcription. The key never
// leaves the harness. Whisper (whisper-1) costs about US$ 0.006 per minute of audio; it hears Portuguese, the owner's language.
const API = "https://api.openai.com/v1/audio/transcriptions";
export const OPENAI_TRANSCRIBE_MODEL = "whisper-1";

export async function transcribe(audio: Uint8Array, mime: string, key: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([audio as Uint8Array<ArrayBuffer>], { type: mime }), "speech.wav");
  form.append("model", OPENAI_TRANSCRIBE_MODEL);
  form.append("language", "pt");
  form.append("response_format", "json");
  let res: Response;
  try {
    res = await fetchImpl(API, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
    });
  } catch {
    throw new Error("Couldn't reach OpenAI to hear you. Check the connection and try again.");
  }
  let body: unknown = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    if (res.status === 401) throw new Error("OpenAI refused the key. Check the OpenAI key in Settings.");
    if (res.status === 429) throw new Error("OpenAI is out of credit or busy. Try again in a moment.");
    throw new Error(`OpenAI could not hear the clip (${res.status}).`);
  }
  const text = body && typeof body === "object" ? (body as Record<string, unknown>).text : undefined;
  return typeof text === "string" ? text.trim() : "";
}
