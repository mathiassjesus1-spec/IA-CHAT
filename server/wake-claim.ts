// "Nome + on" heard by more than one device at once (the PC and the phone in the same room): only one may answer.
// The first claim opens a short round; every device that heard the same phrase in that round claims too, and the one
// that heard it clearest (voice over its own background noise, which is higher on the device nearer to him) wins.
// Claims just after a round lose: that is the same phrase reaching a slower device late.

export const CLAIM_WINDOW_MS = 1_200;
export const LATE_CLAIM_MS = 3_000;

interface Round {
  best: { device: string; score: number };
  waiters: Array<{ device: string; resolve: (win: boolean) => void }>;
}

export class WakeClaims {
  private round: Round | null = null;
  private closedAt = -Infinity;

  private readonly now: () => number;
  private readonly later: (run: () => void, ms: number) => void;

  constructor(now: () => number = Date.now, later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms)) {
    this.now = now;
    this.later = later;
  }

  claim(device: string, score: number): Promise<boolean> {
    if (!this.round && this.now() - this.closedAt < LATE_CLAIM_MS) return Promise.resolve(false);
    return new Promise((resolve) => {
      if (!this.round) {
        const round: Round = { best: { device, score }, waiters: [] };
        this.round = round;
        this.later(() => this.close(round), CLAIM_WINDOW_MS);
      } else if (score > this.round.best.score) this.round.best = { device, score };
      this.round.waiters.push({ device, resolve });
    });
  }

  private close(round: Round): void {
    if (this.round !== round) return;
    this.round = null;
    this.closedAt = this.now();
    for (const waiter of round.waiters) waiter.resolve(waiter.device === round.best.device);
  }
}
