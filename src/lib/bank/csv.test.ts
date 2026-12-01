import { describe, expect, it } from "vitest";
import { decodeEntities, parseCsv } from "./csv";

describe("parseCsv", () => {
  it("gère BOM, CRLF, guillemets et virgules internes", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });
  it("ignore la ligne vide finale", () => {
    expect(parseCsv("a,b\n1,2\n\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("decodeEntities", () => {
  it("décode les entités HTML", () => {
    expect(decodeEntities("Compte d&#39;épargne &amp; Co")).toBe("Compte d'épargne & Co");
  });
});
