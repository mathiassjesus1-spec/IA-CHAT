import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCentralRing } from "./central-ring.ts";

const env = { OMB_CENTRAL_URL: "https://central.example/api/mausbot", OMB_CENTRAL_SECRET: "s3cret" } as NodeJS.ProcessEnv;
const note = (kind: string, threadId = "t1") => ({ kind, botId: "b", botName: "Ada", threadId, title: "Ada", body: "Rodapé arrumado." }) as never;

function harness(e = env) {
  const sent: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown>; raw: string }> = [];
  const ring = createCentralRing({ env: e, log: () => {}, now: () => new Date("2026-12-02T20:00:00Z"), fetch: async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body), raw: init.body });
    return { ok: true, status: 200 };
  } });
  return { ring, sent };
}

describe("central ring", () => {
  it("sends started and ready, signed", () => {
    const { ring, sent } = harness();
    ring.started("t1", "Ada", "arruma o rodapé da loja");
    ring.started("t1", "Ada", "e a cor também"); // same work while it runs
    ring.notified(note("done"));
    expect(sent.map((s) => s.body.evento)).toEqual(["trabalhando", "pronto"]);
    expect(sent[0]!.body.trabalho).toBe(sent[1]!.body.trabalho);
    expect(sent[1]!.body.resposta).toBe("Rodapé arrumado.");
    expect(sent[0]!.body.em).toBe("2026-12-02T20:00:00.000Z");
    const expected = createHmac("sha256", "s3cret").update(sent[1]!.raw).digest("hex");
    expect(sent[1]!.headers["x-mausbot-assinatura"]).toBe(`sha256=${expected}`);
  });

  it("rings when the bot needs the person, and on failure", () => {
    const { ring, sent } = harness();
    ring.started("t1", "Ada", "faz o deploy");
    ring.notified(note("approval"));
    ring.started("t2", "Ada", "outra");
    ring.notified(note("turn-failed", "t2"));
    expect(sent.map((s) => s.body.evento)).toEqual(["trabalhando", "pronto", "trabalhando", "falhou"]);
    expect(String(sent[1]!.body.titulo)).toMatch(/^Precisa de você/);
  });

  it("ignores work it did not see start, and stays off without a secret or https", () => {
    const { ring, sent } = harness();
    ring.notified(note("done", "other"));
    expect(sent).toEqual([]);
    for (const e of [{ OMB_CENTRAL_URL: env.OMB_CENTRAL_URL }, { OMB_CENTRAL_URL: "http://central.example/x", OMB_CENTRAL_SECRET: "s" }]) {
      const off = harness(e as NodeJS.ProcessEnv);
      off.ring.started("t1", "Ada", "x");
      expect(off.sent).toEqual([]);
    }
  });
});
