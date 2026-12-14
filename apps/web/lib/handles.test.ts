import { describe, expect, it } from "vitest";
import { suggestHandle, suggestSlug } from "./handles";

describe("suggestHandle and suggestSlug", () => {
  it("strips trailing hyphens introduced by slicing at the max length", () => {
    expect(suggestHandle("abcdefghijklmnopqrstuvw-xyz")).toBe("abcdefghijklmnopqrstuvw");
    expect(suggestSlug("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbb")).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("returns empty string for too-short handles", () => {
    expect(suggestHandle("ab")).toBe("");
    expect(suggestHandle(null)).toBe("");
  });
});
