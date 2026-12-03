import { describe, expect, it } from "vitest";
import { SpeechClips, wakeLong, wakeMatch, wakePhrases } from "./voice-wake";

const BOTS = [
  { id: "dlab", name: "Dlab", threadId: "t-dlab" },
  { id: "grok", name: "Grok", threadId: "t-grok" },
];

describe("wake phrases", () => {
  it("says each name by sound, with on and om", () => {
    const phrases = wakePhrases(BOTS).map((entry) => entry.phrase);
    expect(phrases).toContain("chat on");
    expect(phrases).toContain("xá om");
    expect(phrases).toContain("dê lábio on");
    expect(phrases).toContain("grok on");
  });

  it("calls only when the whole clip is exactly one phrase", () => {
    const phrases = wakePhrases(BOTS);
    expect(wakeMatch(["chat on"], phrases)).toEqual({ kind: "chat" });
    expect(wakeMatch(["grok om"], phrases)).toEqual({ kind: "bot", botId: "grok", threadId: "t-grok" });
    expect(wakeMatch(["rela [unk] grok on"], phrases)).toBeNull();
    expect(wakeMatch(["grok on", "chat on"], phrases)).toBeNull();
    expect(wakeMatch(["on"], phrases)).toBeNull();
    expect(wakeMatch([], phrases)).toBeNull();
  });

  it("opens Chat on when the model hears only \"chat\", or the phrase split in two, but never a bot without its on", () => {
    const phrases = wakePhrases(BOTS);
    expect(wakeMatch(["chat"], phrases)).toEqual({ kind: "chat" });
    expect(wakeMatch(["chat", "on"], phrases)).toEqual({ kind: "chat" });
    expect(wakeMatch(["grok"], phrases)).toBeNull();
    expect(wakeMatch(["chat [unk]"], phrases)).toBeNull();
    expect(wakeMatch(["chato"], phrases)).toBeNull();
  });

  it("takes only a clip as long as saying \"nome on\" (spoken audio: 640 to 960 ms; \"tchau\" 512, a sentence 2.1 s and up)", () => {
    expect([640, 832, 960].every(wakeLong)).toBe(true);
    expect([448, 512, 2112, 2368].some(wakeLong)).toBe(false);
  });
});

describe("SpeechClips", () => {
  const chunk = (level: number) => new Float32Array(1024).fill(level);
  const feed = (clips: SpeechClips, level: number, ms: number) => {
    for (let i = 0; i < Math.round(ms / 64); i++) clips.push(chunk(level));
  };

  it("hands over a short phrase after a pause", () => {
    const got: Float32Array[] = [];
    const clips = new SpeechClips((clip) => got.push(clip), 64);
    feed(clips, 0.001, 1000);
    feed(clips, 0.2, 900);
    feed(clips, 0.001, 600);
    expect(got).toHaveLength(1);
  });

  it("never hands over long talk, music or game audio", () => {
    const got: Float32Array[] = [];
    const clips = new SpeechClips((clip) => got.push(clip), 64);
    feed(clips, 0.001, 1000);
    feed(clips, 0.2, 8000);
    feed(clips, 0.001, 600);
    expect(got).toHaveLength(0);
  });

  it("ignores a click shorter than a word", () => {
    const got: Float32Array[] = [];
    const clips = new SpeechClips((clip) => got.push(clip), 64);
    feed(clips, 0.001, 1000);
    feed(clips, 0.2, 130);
    feed(clips, 0.001, 600);
    expect(got).toHaveLength(0);
  });

  it("scores the same phrase higher on the device nearer to him", () => {
    const scores: number[] = [];
    for (const level of [0.05, 0.3]) {
      const clips = new SpeechClips((_clip, score) => scores.push(score), 64);
      feed(clips, 0.005, 1000);
      feed(clips, level, 900);
      feed(clips, 0.005, 600);
    }
    expect(scores).toHaveLength(2);
    expect(scores[1]).toBeGreaterThan(scores[0] * 3);
  });
});
