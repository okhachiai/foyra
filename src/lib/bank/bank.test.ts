import { describe, expect, it } from "vitest";
import { dedupeKey, merchantKey } from "./normalize";
import { OfxFormatError, parseAmount, parseOfx } from "./ofx";
import { defaultRules, matchRule } from "./rules";

describe("merchantKey", () => {
  it.each([
    ["PAIEMENT CB 2711 PARIS CARREFOUR MARKET CARTE 4974XXXX1234", "PARIS CARREFOUR MARKET"],
    ["PRLV SEPA EDF CLIENTS PARTICULIERS REF:123456789", "EDF CLIENTS PARTICULIERS"],
    ["DELIVEROO PARIS 12/04 CARTE X344", "DELIVEROO PARIS"],
  ])("%s → %s", (raw, key) => expect(merchantKey(raw)).toBe(key));
  it("dedupeKey distingue le rang d'une opération identique", () =>
    expect(dedupeKey("2026-01-01", -250, "Café", 0)).not.toBe(dedupeKey("2026-01-01", -250, "Café", 1)));
});

describe("parseAmount", () => {
  it.each([["-1 234,56", -123456], ["1234.56", 123456], ["12,5 €", 1250], ["(7,00)", -700]])("%s", (s, c) => expect(parseAmount(s)).toBe(c));
  it("refuse un montant illisible", () => expect(() => parseAmount("abc")).toThrow(OfxFormatError));
});

const SGML = `OFXHEADER:100\nCHARSET:1252\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>30047<ACCTID>00012345678\n</BANKACCTFROM>\n<BANKTRANLIST>\n<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261127120000<TRNAMT>-12,50<FITID>A1<NAME>PAIEMENT CB CARREFOUR<MEMO>CARTE X344</STMTTRN>\n<STMTTRN><DTPOSTED>20261128<TRNAMT>2100.00<FITID>A2<NAME>VIR SALAIRE</STMTTRN>\n</BANKTRANLIST><LEDGERBAL><BALAMT>1500.10<DTASOF>20261128</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

describe("parseOfx", () => {
  it("lit un relevé SGML (feuilles non fermées)", () => {
    const [s] = parseOfx(Buffer.from(SGML, "latin1"));
    expect(s).toMatchObject({ accountId: "00012345678", kind: "bank", balanceCents: 150010, balanceDate: "2026-11-28" });
    expect(s.transactions.map((t) => [t.bookingDate, t.amountCents, t.ref])).toEqual([["2026-11-27", -1250, "A1"], ["2026-11-28", 210000, "A2"]]);
  });
  it("refuse un fichier non OFX", () => expect(() => parseOfx(Buffer.from("a,b,c"))).toThrow(OfxFormatError));
});

describe("matchRule", () => {
  const rules = defaultRules();
  it("classe par motif, mot entier", () => expect(matchRule(rules, "CARREFOUR MARKET", "", -500)?.category).toBe("Alimentation"));
  it("« SALAIRE » au débit n'est pas un revenu", () => expect(matchRule(rules, "SALAIRE", "", -500)).toBeNull());
  it("une règle perso passe avant les règles par défaut", () => {
    const perso = { pattern: "CARREFOUR", category: "Cadeaux", builtin: false, income: false };
    expect(matchRule([...rules, perso], "CARREFOUR MARKET", "", -500)?.category).toBe("Cadeaux");
  });
  it("une rentrée chez la mutuelle devient un remboursement", () =>
    expect(matchRule(rules, "MUTUELLE", "", 4000, { Santé: "Remboursements santé" })?.category).toBe("Remboursements santé"));
});

import { planImport, type Cat } from "./import";

describe("planImport", () => {
  const cats: Cat[] = [
    { id: "food", name: "Food", kind: "EXPENSE", parentId: null },
    { id: "inc", name: "Income", kind: "INCOME", parentId: null },
  ];
  const st = (accountId: string, transactions: { bookingDate: string; amountCents: number; label: string; ref: string | null }[]) =>
    ({ accountId, bankId: null, kind: "bank" as const, currency: "EUR", balanceCents: null, balanceDate: null, transactions });
  const a = st("A", [
    { bookingDate: "2026-11-02", amountCents: -1250, label: "PAIEMENT CB CARREFOUR MARKET", ref: "1" },
    { bookingDate: "2026-11-03", amountCents: 210000, label: "VIR SALAIRE ACME", ref: "2" },
    { bookingDate: "2026-11-04", amountCents: -50000, label: "VIR LIVRET", ref: "3" },
  ]);
  const b = st("B", [{ bookingDate: "2026-11-05", amountCents: 50000, label: "VIR DE COMPTE A", ref: "9" }]);

  it("catégorise avec les catégories du foyer et écarte les virements internes", () => {
    const p = planImport([a, b], new Set(), cats, []);
    expect(p.transfers).toBe(2);
    expect(p.rows.map((r) => r.categoryId)).toEqual(["food", "inc"]);
  });
  it("rejouer le même fichier n'ajoute rien", () => {
    const first = planImport([a, b], new Set(), cats, []);
    const again = planImport([a, b], new Set(first.rows.map((r) => r.importKey)), cats, []);
    expect(again.rows).toHaveLength(0);
    expect(again.duplicates).toBeGreaterThanOrEqual(2);
  });
  it("une règle apprise passe avant les règles par défaut", () => {
    const p = planImport([a], new Set(), [...cats, { id: "x", name: "Fun", kind: "EXPENSE", parentId: null }], [{ pattern: "CARREFOUR", categoryId: "x" }]);
    expect(p.rows[0].categoryId).toBe("x");
  });
});
