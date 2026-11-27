import { describe, expect, it } from "vitest";
import { parseFlash } from "./flash";

describe("parseFlash", () => {
  it("reads a valid message and rejects junk", () => {
    expect(parseFlash(JSON.stringify({ type: "success", text: "Saved.", n: "a1" }))).toEqual({ type: "success", text: "Saved.", vars: undefined, n: "a1" });
    expect(parseFlash(JSON.stringify({ type: "boom", text: "x" }))).toBeNull();
    expect(parseFlash("not json 100%")).toBeNull();
    expect(parseFlash(undefined)).toBeNull();
  });
});
