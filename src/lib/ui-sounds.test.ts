import { describe, expect, it } from "vitest";

import { notificationSound, playUiSound, UI_SOUND_NOTES } from "./ui-sounds";

describe("interface sounds", () => {
  it("asks for an approval or a question, fails for a failure, and is done otherwise", () => {
    expect(notificationSound("approval")).toBe("ask");
    expect(notificationSound("question")).toBe("ask");
    expect(notificationSound("turn-failed")).toBe("failed");
    expect(notificationSound("routine-failed")).toBe("failed");
    expect(notificationSound("done")).toBe("done");
    expect(notificationSound("mention")).toBe("done");
  });

  it("keeps every sound under half a second", () => {
    for (const notes of Object.values(UI_SOUND_NOTES)) for (const [, at, length] of notes) expect(at + length).toBeLessThan(0.5);
  });

  it("stays silent where there is no audio engine", () => {
    expect(() => playUiSound("send")).not.toThrow();
  });
});
