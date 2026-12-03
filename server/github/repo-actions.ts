// The agents tool "github": what a bot does on GitHub beyond git itself, with the person's GitHub sign-in on this
// server (Apps > GitHub). Create a repository in his account, merge a pull request, list his repositories. The token
// stays here: the bot gets only GitHub's answer, never the token. Whether a call needs his yes is the conversation's
// approval level, as for any tool that changes something.
import { z } from "zod";

const API = "https://api.github.com";
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const FULL_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export const githubAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_repo"),
    name: z.string().regex(NAME, "A repository name: letters, numbers, dots, dashes and underscores."),
    private: z.boolean().default(true),
    description: z.string().max(350).optional(),
    /** Start it with a README, so it can be cloned and pushed to at once. */
    auto_init: z.boolean().default(true),
  }).strict(),
  z.object({
    action: z.literal("merge_pull_request"),
    repo: z.string().regex(FULL_NAME, "owner/name"),
    number: z.number().int().positive(),
    method: z.enum(["squash", "merge", "rebase"]).default("squash"),
  }).strict(),
  z.object({ action: z.literal("list_repos") }).strict(),
]);
export type GithubAction = z.infer<typeof githubAction>;

export const NOT_SIGNED_IN = "GitHub is not connected on this server. Ask the person to open Apps, then GitHub, and press Connect GitHub (a code typed on github.com, no password here). Then try again.";

type Fetch = typeof fetch;

async function call(fetchImpl: Fetch, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | Array<Record<string, unknown>> }> {
  const response = await fetchImpl(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "IA-CHAT", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 300) }; }
  return { status: response.status, data };
}

function failure(status: number, data: unknown): string {
  const message = typeof (data as { message?: unknown })?.message === "string" ? (data as { message: string }).message : `GitHub answered ${status}`;
  const errors = Array.isArray((data as { errors?: unknown })?.errors) ? ((data as { errors: Array<{ message?: string }> }).errors.map((e) => e?.message).filter(Boolean).join("; ")) : "";
  return `${message}${errors ? ` (${errors})` : ""}`.slice(0, 500);
}

/** Runs one action with `token`; `refused` is told when GitHub says the sign-in no longer works. */
export async function runGithubAction(input: GithubAction, token: string | null, deps: { fetch?: Fetch; refused?: () => void } = {}): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  if (!token) return { ok: false, error: NOT_SIGNED_IN };
  const fetchImpl = deps.fetch ?? fetch;
  const done = (status: number, data: unknown) => {
    if (status === 401) deps.refused?.();
    return { ok: false as const, error: status === 401 ? `${NOT_SIGNED_IN} (GitHub refused the saved sign-in.)` : failure(status, data) };
  };
  if (input.action === "create_repo") {
    const { status, data } = await call(fetchImpl, token, "POST", "/user/repos", { name: input.name, private: input.private, auto_init: input.auto_init, ...(input.description ? { description: input.description } : {}) });
    if (status !== 201) return done(status, data);
    const repo = data as Record<string, unknown>;
    return { ok: true, result: { full_name: repo.full_name, private: repo.private, url: repo.html_url, clone_url: repo.clone_url, default_branch: repo.default_branch ?? "main" } };
  }
  if (input.action === "merge_pull_request") {
    const { status, data } = await call(fetchImpl, token, "PUT", `/repos/${input.repo}/pulls/${input.number}/merge`, { merge_method: input.method });
    if (status !== 200) return done(status, data);
    const merged = data as Record<string, unknown>;
    return { ok: true, result: { merged: merged.merged === true, sha: merged.sha, message: merged.message } };
  }
  const { status, data } = await call(fetchImpl, token, "GET", "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator");
  if (status !== 200 || !Array.isArray(data)) return done(status, data);
  return { ok: true, result: { repos: data.map((repo) => ({ full_name: repo.full_name, private: repo.private, default_branch: repo.default_branch, updated_at: repo.updated_at })) } };
}
