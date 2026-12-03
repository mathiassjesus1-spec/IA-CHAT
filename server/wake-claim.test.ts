import { describe, expect, it } from "vitest";
import { CLAIM_WINDOW_MS, LATE_CLAIM_MS, WakeClaims } from "./wake-claim.ts";

function clock() {
  let time = 0;
  const timers: Array<{ at: number; run: () => void }> = [];
  return {
    now: () => time,
    later: (run: () => void, ms: number) => void timers.push({ at: time + ms, run }),
    advance(ms: number) {
      time += ms;
      for (const timer of timers.splice(0).sort((a, b) => a.at - b.at)) {
        if (timer.at <= time) timer.run();
        else timers.push(timer);
      }
    },
  };
}

describe("WakeClaims", () => {
  it("lets a lone device answer", async () => {
    const c = clock();
    const claims = new WakeClaims(c.now, c.later);
    const win = claims.claim("phone", 3);
    c.advance(CLAIM_WINDOW_MS);
    expect(await win).toBe(true);
  });

  it("gives the round to the device that heard it clearest, even when it claimed second", async () => {
    const c = clock();
    const claims = new WakeClaims(c.now, c.later);
    const pc = claims.claim("pc", 2);
    c.advance(400);
    const phone = claims.claim("phone", 9);
    c.advance(CLAIM_WINDOW_MS);
    expect([await pc, await phone]).toEqual([false, true]);
  });

  it("turns down a late echo of the same phrase, then opens again", async () => {
    const c = clock();
    const claims = new WakeClaims(c.now, c.later);
    const first = claims.claim("phone", 5);
    c.advance(CLAIM_WINDOW_MS);
    await first;
    expect(await claims.claim("pc", 50)).toBe(false);
    c.advance(LATE_CLAIM_MS);
    const next = claims.claim("pc", 1);
    c.advance(CLAIM_WINDOW_MS);
    expect(await next).toBe(true);
  });
});
