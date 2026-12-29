import { describe, it, expect } from "vitest";
import { dayBoard, mosaicStatus } from "./useMosaicGame";

// REGRESSION, reported 2026-12-29. A player finished Mosaic on a laptop and left the tab open.
// Two days later the laptop woke, and the first render read the new date while the board and
// guesses in memory were still the old day's: the finish was reported again, under the new
// date, and the server recorded a win for a board the player had never seen. Their phone then
// showed "played on another device".
//
// There is no hook harness in this project, so the two pieces the hook decides with are
// exported and tested directly, like the hydration tokens in rolloverProgress.test.ts.

const yesterday = "2026-12-27";
const today = "2026-12-29";

describe("dayBoard", () => {
  it("keeps a board that belongs to today", () => {
    const b = { date: today, answerId: "a" };
    expect(dayBoard(b, today)).toBe(b);
  });

  // THE BUG: the same board object after the rollover must read as no board at all.
  it("drops a board from another day", () => {
    expect(dayBoard({ date: yesterday, answerId: "a" }, today)).toBeNull();
  });

  it("drops a result read back from the server for another day", () => {
    expect(dayBoard({ date: yesterday, won: true, guesses: 4 }, today)).toBeNull();
  });

  it("passes null through", () => {
    expect(dayBoard(null, today)).toBeNull();
  });
});

describe("mosaicStatus", () => {
  const base = {
    hasBoard: true, benchSolved: false, elsewhere: null, anyCorrect: false,
    gaveUp: false, guessCount: 0, maxGuesses: 8,
  };

  // Yesterday's winning guesses are still in state, but the board was dropped: nothing finished.
  it("is playing while there is no board for today, whatever the old guesses say", () => {
    expect(mosaicStatus({ ...base, hasBoard: false, anyCorrect: true, guessCount: 4 })).toBe("playing");
    expect(mosaicStatus({ ...base, hasBoard: false, gaveUp: true })).toBe("playing");
    expect(mosaicStatus({ ...base, hasBoard: false, elsewhere: { won: true } })).toBe("playing");
  });

  it("is won on a correct guess", () => {
    expect(mosaicStatus({ ...base, anyCorrect: true, guessCount: 4 })).toBe("won");
  });

  it("is lost on giving up or running out of guesses", () => {
    expect(mosaicStatus({ ...base, gaveUp: true })).toBe("lost");
    expect(mosaicStatus({ ...base, guessCount: 8 })).toBe("lost");
  });

  it("follows a result played on another device", () => {
    expect(mosaicStatus({ ...base, elsewhere: { won: true } })).toBe("won");
    expect(mosaicStatus({ ...base, elsewhere: { won: false } })).toBe("lost");
  });

  it("is playing on a fresh board", () => {
    expect(mosaicStatus(base)).toBe("playing");
  });
});
