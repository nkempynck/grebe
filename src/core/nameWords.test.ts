import { describe, expect, it } from "vitest";
import { nameWordsWithJoins } from "./nameWords";

const keep = (w: string) => w.length >= 3 && w !== "the" && w !== "great";

describe("nameWordsWithJoins", () => {
  it("counts a spaced compound closed up, so it matches the closed spelling", () => {
    expect(nameWordsWithJoins("Cuban tree frog", keep)).toContain("treefrog");
    expect(nameWordsWithJoins("Gray treefrog", keep)).toContain("treefrog");
  });

  it("treats a hyphen like a space", () => {
    expect(nameWordsWithJoins("Javan hawk-eagle", keep)).toEqual(["javan", "hawk", "eagle", "javanhawk", "hawkeagle"]);
  });

  it("never joins across a word that does not count", () => {
    expect(nameWordsWithJoins("Great crested grebe", keep)).toEqual(["crested", "grebe", "crestedgrebe"]);
    expect(nameWordsWithJoins("Tree of heaven", keep)).toEqual(["tree", "heaven"]);
  });
});
