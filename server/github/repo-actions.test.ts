import { describe, expect, it } from "vitest";
import { githubAction, NOT_SIGNED_IN, runGithubAction } from "./repo-actions.ts";

function fakeGithub(answers: Record<string, { status: number; body: unknown }>) {
  const calls: Array<{ method: string; url: string; body: unknown; auth: string | null }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init.headers).get("authorization") });
    const answer = answers[`${method} ${new URL(url).pathname}`] ?? { status: 404, body: { message: "Not Found" } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("the github tool", () => {
  it("creates a private repository in his account with a README, so it can be cloned at once", async () => {
    const github = fakeGithub({ "POST /user/repos": { status: 201, body: { full_name: "m/loja-nova", private: true, html_url: "https://github.com/m/loja-nova", clone_url: "https://github.com/m/loja-nova.git", default_branch: "main" } } });
    const input = githubAction.parse({ action: "create_repo", name: "loja-nova" });
    const done = await runGithubAction(input, "tok", { fetch: github.fetchImpl });
    expect(done).toEqual({ ok: true, result: { full_name: "m/loja-nova", private: true, url: "https://github.com/m/loja-nova", clone_url: "https://github.com/m/loja-nova.git", default_branch: "main" } });
    expect(github.calls[0]).toMatchObject({ method: "POST", url: "https://api.github.com/user/repos", body: { name: "loja-nova", private: true, auto_init: true }, auth: "Bearer tok" });
    expect(JSON.stringify(done)).not.toContain("tok\"");
  });

  it("merges a pull request, squash unless asked", async () => {
    const github = fakeGithub({ "PUT /repos/m/ia-chat/pulls/1/merge": { status: 200, body: { merged: true, sha: "abc", message: "Pull Request successfully merged" } } });
    const done = await runGithubAction(githubAction.parse({ action: "merge_pull_request", repo: "m/ia-chat", number: 1 }), "tok", { fetch: github.fetchImpl });
    expect(done).toEqual({ ok: true, result: { merged: true, sha: "abc", message: "Pull Request successfully merged" } });
    expect(github.calls[0]!.body).toEqual({ merge_method: "squash" });
  });

  it("says how to connect GitHub when there is no sign-in, and marks a refused one", async () => {
    expect(await runGithubAction(githubAction.parse({ action: "list_repos" }), null)).toEqual({ ok: false, error: NOT_SIGNED_IN });
    let refused = 0;
    const github = fakeGithub({ "GET /user/repos": { status: 401, body: { message: "Bad credentials" } } });
    const done = await runGithubAction(githubAction.parse({ action: "list_repos" }), "old", { fetch: github.fetchImpl, refused: () => { refused += 1; } });
    expect(done.ok).toBe(false);
    expect(refused).toBe(1);
  });

  it("passes GitHub's reason on, and takes only plain names", async () => {
    const github = fakeGithub({ "POST /user/repos": { status: 422, body: { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] } } });
    expect(await runGithubAction(githubAction.parse({ action: "create_repo", name: "ia-chat" }), "tok", { fetch: github.fetchImpl })).toEqual({ ok: false, error: "Repository creation failed. (name already exists on this account)" });
    expect(githubAction.safeParse({ action: "create_repo", name: "../x" }).success).toBe(false);
    expect(githubAction.safeParse({ action: "merge_pull_request", repo: "m/x/../y", number: 1 }).success).toBe(false);
  });
});
