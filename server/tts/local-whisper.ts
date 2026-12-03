// Dictation by a Whisper installed on this server (whisper.cpp, set up by deploy/hostinger/instalar.sh). Each clip runs
// the program once: it loads the model, hears the clip and exits, so nothing stays in memory between recordings. No key,
// no cost per minute; the audio never leaves the server.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The folder holding `whisper-cli` and `ggml-model.bin`; OMB_WHISPER_DIR overrides it. */
export function localWhisperDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OMB_WHISPER_DIR?.trim() || join(homedir(), ".local", "share", "whisper");
}

export interface LocalWhisper {
  bin: string;
  model: string;
}

/** null until both the program and its model are installed. */
export function localWhisper(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): LocalWhisper | null {
  const dir = localWhisperDir(env);
  const bin = join(dir, "whisper-cli");
  const model = join(dir, "ggml-model.bin");
  return exists(bin) && exists(model) ? { bin, model } : null;
}

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 64 * 1024;

// What Whisper writes for silence or noise, never something the person said: tags like [BLANK_AUDIO] or (música), and the
// subtitle credits it learned from videos.
const TAG = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g;
const PHANTOMS = [/legendas? (pela|por) comunidade/i, /amara\.?org/i, /inscreva-se/i, /^(obrigad[oa]|tchau)[.!]?$/i, /^\W*$/];

/** The words heard, without Whisper's tags and phantom phrases. */
export function cleanWhisperText(raw: string): string {
  const text = raw.replace(TAG, " ").replace(/\s+/g, " ").trim();
  return PHANTOMS.some((phantom) => phantom.test(text)) ? "" : text;
}

export interface RunResult {
  code: number | null;
  stdout: string;
}

export type Runner = (bin: string, args: string[], signal: AbortSignal) => Promise<RunResult>;

const run: Runner = (bin, args, signal) => new Promise((resolve, reject) => {
  const child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"], signal });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (stdout.length < MAX_OUTPUT) stdout += chunk;
  });
  child.on("error", reject);
  child.on("close", (code) => resolve({ code, stdout }));
});

/** `audio` is the page's 16 kHz mono WAV, the format whisper.cpp reads. */
export async function transcribe(audio: Uint8Array, whisper: LocalWhisper, signal?: AbortSignal, runner: Runner = run, threads = 2): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "omb-whisper-"));
  try {
    const file = join(dir, "speech.wav");
    await writeFile(file, audio);
    const stop = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
    let result: RunResult;
    try {
      result = await runner(whisper.bin, ["-m", whisper.model, "-f", file, "-l", "pt", "-t", String(threads), "-nt", "-np"], stop);
    } catch {
      throw new Error("The server's Whisper could not hear the clip. Try again.");
    }
    if (result.code !== 0) throw new Error("The server's Whisper could not hear the clip. Try again.");
    return cleanWhisperText(result.stdout);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
