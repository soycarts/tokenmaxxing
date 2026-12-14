import { describe, expect, it } from "vitest";
import { safeNext } from "./redirect";

describe("safeNext", () => {
  it("keeps relative paths and rejects anything that leaves the site", () => {
    expect(safeNext("/link?code=ABCDEFGH")).toBe("/link?code=ABCDEFGH");
    expect(safeNext("//example.com")).toBe("/me");
    expect(safeNext("/\\example.com")).toBe("/me");
    expect(safeNext("/\t/example.com")).toBe("/me");
    expect(safeNext("/\n/example.com")).toBe("/me");
    expect(safeNext("/\r/example.com")).toBe("/me");
    expect(safeNext("/me\u0000")).toBe("/me");
    expect(safeNext("https://example.com")).toBe("/me");
    expect(safeNext(undefined, "/")).toBe("/");
  });
});
