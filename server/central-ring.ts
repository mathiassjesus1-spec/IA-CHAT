// Fork: tells Matheus's Central app (central-voz) when a bot starts and finishes work he asked for, so his phone shows it
// on the Dynamic Island and rings ("a Central está ligando") when it is ready or needs him.
//
// Off unless OMB_CENTRAL_URL is set (for example https://central-voz.vercel.app/api/mausbot). The shared secret comes
// from OMB_CENTRAL_SECRET_FILE or the systemd credential `omb-central-secret` (OMB_CENTRAL_SECRET also works, but an env
// var is visible to the process tree). Each message is signed with HMAC-SHA256 and carries its time, so the Central
// refuses anything unsigned or replayed later. Only the bot's name, a short title, the request and the reply are sent.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Notification } from "../shared/notification.ts";

type Evento = "trabalhando" | "pronto" | "falhou";
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

export interface CentralRing {
  /** A person's message started a turn on this thread. */
  started(threadId: string, botName: string, text: string): void;
  /** A notification the server raised; `done`, `turn-failed` and the ones that wait on the person close the work. */
  notified(notification: Notification | null): void;
}

const NEEDS_PERSON = new Set(["approval", "question", "secret", "sign-in"]);

function readSecret(env: NodeJS.ProcessEnv): string | null {
  if (env.OMB_CENTRAL_SECRET) return env.OMB_CENTRAL_SECRET.trim();
  const file = env.OMB_CENTRAL_SECRET_FILE || (env.CREDENTIALS_DIRECTORY ? join(env.CREDENTIALS_DIRECTORY, "omb-central-secret") : "");
  if (!file) return null;
  try { return readFileSync(file, "utf8").trim() || null; } catch { return null; }
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function titleOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return short(line, 80) || "Trabalho no MausBot";
}

export function createCentralRing(options: { env?: NodeJS.ProcessEnv; fetch?: Fetch; now?: () => Date; log?: (line: string) => void } = {}): CentralRing {
  const env = options.env ?? process.env;
  const url = env.OMB_CENTRAL_URL?.trim();
  const secret = url ? readSecret(env) : null;
  const log = options.log ?? ((line) => console.warn(line));
  if (!url || !secret) {
    if (url) log("central: OMB_CENTRAL_URL is set but no secret was found, so the Central is not told about work");
    return { started() {}, notified() {} };
  }
  if (!url.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
    log("central: OMB_CENTRAL_URL must be https, so the Central is not told about work");
    return { started() {}, notified() {} };
  }
  const send = options.fetch ?? (fetch as unknown as Fetch);
  const now = options.now ?? (() => new Date());
  /** Work still open per thread: its id and what was asked. */
  const open = new Map<string, { trabalho: string; bot: string; titulo: string; pedido: string }>();
  let counter = 0;

  const post = (evento: Evento, work: { trabalho: string; bot: string; titulo: string; pedido: string }, resposta?: string) => {
    const body = JSON.stringify({ evento, ...work, ...(resposta !== undefined ? { resposta: short(resposta, 6000) } : {}), em: now().toISOString() });
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    send(url, { method: "POST", headers: { "Content-Type": "application/json", "x-mausbot-assinatura": `sha256=${signature}` }, body, signal: AbortSignal.timeout(15_000) })
      .then((res) => { if (!res.ok) log(`central: the Central answered ${res.status}`); })
      .catch((error: unknown) => log(`central: could not reach the Central (${error instanceof Error ? error.message : String(error)})`));
  };

  return {
    started(threadId, botName, text) {
      if (open.has(threadId)) return; // a follow-up while the bot works stays the same piece of work
      counter += 1;
      const work = { trabalho: `${threadId}:${Date.now().toString(36)}${counter}`, bot: short(botName, 60), titulo: titleOf(text), pedido: short(text, 4000) };
      open.set(threadId, work);
      post("trabalhando", work);
    },
    notified(notification) {
      if (!notification) return;
      const work = open.get(notification.threadId);
      if (!work) return;
      if (notification.kind === "done") {
        open.delete(notification.threadId);
        post("pronto", work, notification.body);
      } else if (notification.kind === "turn-failed" || notification.kind === "incident") {
        open.delete(notification.threadId);
        post("falhou", work, notification.body);
      } else if (NEEDS_PERSON.has(notification.kind)) {
        open.delete(notification.threadId);
        post("pronto", { ...work, titulo: short(`Precisa de você: ${work.titulo}`, 200) }, `${notification.title}. ${notification.body}`.trim());
      }
    },
  };
}
