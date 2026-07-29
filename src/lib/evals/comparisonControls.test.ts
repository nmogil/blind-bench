import { describe, expect, it } from "vitest";
import { comparisonChoiceForKey } from "./comparisonControls";

describe("blind comparison controls", () => {
  it.each([
    ["ArrowLeft", "first"],
    ["ArrowRight", "second"],
    ["=", "same"],
    ["n", "neither"],
    ["N", "neither"],
    ["s", "cannot_judge"],
    ["S", "cannot_judge"],
    ["Enter", null],
  ])("maps %s to %s", (key, expected) => {
    expect(comparisonChoiceForKey(key)).toBe(expected);
  });
});
