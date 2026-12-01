import { describe, expect, it } from "vitest";
import { dedupeKey, isOpaqueKey, keyHasPattern, merchantKey } from "./normalize";
import { OfxFormatError, parseAmount, parseOfx, type OfxStatement } from "./ofx";
import { readStatements } from "./read";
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

describe("readStatements", () => {
  const ofx = Buffer.from(`OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>1<ACCTID>111</BANKACCTFROM>\n<BANKTRANLIST>\n<STMTTRN><DTPOSTED>20261102<TRNAMT>-12,50<FITID>A1<NAME>CB ZORG</STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`, "latin1");
  const csv = Buffer.from("Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde\nPaiement par carte,Valeur actuelle,2026-11-02 10:00:00,2026-11-03 10:00:00,Carrefour,-3.80,0.00,EUR,TERMINÉ,1\n");
  const f = (name: string, data: Buffer) => ({ name, data: new Uint8Array(data) });
  it("lit OFX et CSV Revolut ensemble", () => {
    expect(readStatements([f("a.ofx", ofx), f("b.csv", csv)]).map((s) => s.accountId).sort()).toEqual(["111", "REVOLUT-COURANT"]);
  });
  it("nomme le fichier illisible", () => {
    expect(() => readStatements([f("notes.csv", Buffer.from("a,b\n1,2"))])).toThrow(/notes\.csv/);
  });
  it("limite le nombre et la taille des fichiers", () => {
    expect(() => readStatements(Array.from({ length: 11 }, (_, i) => f(`${i}.ofx`, ofx)))).toThrow(OfxFormatError);
    expect(() => readStatements([{ name: "big.csv", data: new Uint8Array(5_000_001) }])).toThrow(OfxFormatError);
  });
});

describe("planImport — Revolut", () => {
  const st = (accountId: string, transactions: OfxStatement["transactions"], savings = false): OfxStatement =>
    ({ accountId, bankId: null, kind: "bank", currency: "EUR", balanceCents: null, balanceDate: null, transactions, ...(savings && { savings }) });
  const tx = (bookingDate: string, amountCents: number, label: string, extra: object = {}) => ({ bookingDate, amountCents, label, ref: null, ...extra });
  const cats = [{ id: "rev", name: "Revenus", kind: "INCOME" as const, parentId: null }, { id: "sav", name: "Épargne", kind: "EXPENSE" as const, parentId: null, savings: true }];
  const plan = (sts: OfxStatement[], known = new Set<string>()) => planImport(sts, known, cats, []);

  it("virement courant → épargne : le côté courant est écarté, le dépôt devient un versement d'épargne (dépense)", () => {
    const p = plan([st("REVOLUT-COURANT", [tx("2026-10-30", -75000, "À EUR Compte d'épargne", { transfer: true })]), st("REVOLUT-EPARGNE", [tx("2026-11-02", 75000, "À EUR Compte d'épargne", { transfer: true })], true)]);
    expect([p.rows.map((r) => r.amountCents), p.transfers]).toEqual([[-75000], 1]);
  });
  it("poche d'épargne en net : dépôt = versement (dépense), retrait = retour (revenu), tous deux dans la catégorie d'épargne", () => {
    const p = plan([st("REVOLUT-EPARGNE", [tx("2026-11-27", 27000, "Dépôt sur Compte d'épargne", { transfer: true }), tx("2026-11-28", -27000, "Retrait depuis Compte d'épargne", { transfer: true })], true)]);
    expect(p.rows.map((r) => [r.amountCents, r.categoryId]).sort()).toEqual([[-27000, "sav"], [27000, "sav"]]);
  });
  it("apparie un débit CIC et une recharge Revolut même sans mot « virement »", () => {
    const p = plan([st("111", [tx("2026-10-30", -10000, "ACHAT SEPA REVOLUT")]), st("REVOLUT-COURANT", [tx("2026-10-30", 10000, "Recharge via Open Banking", { transfer: true })])]);
    expect([p.rows.length, p.transfers]).toEqual([0, 2]);
  });
  it("garde un virement marqué sans contrepartie", () => {
    const p = plan([st("REVOLUT-COURANT", [tx("2026-10-30", 5000, "Virement de : PAUL MARTIN", { transfer: true })])]);
    expect(p.rows.length).toBe(1);
  });
  it("épargne : même clé avec ou sans heure (CSV courant / relevé d'épargne)", () => {
    const a = plan([st("REVOLUT-EPARGNE", [tx("2026-11-01", 4, "Intérêts", { ref: "2026-11-01 07:48:06|4|Intérêts|0" })], true)]);
    const b = plan([st("REVOLUT-EPARGNE", [tx("2026-11-01", 4, "Intérêts nets versés")], true)], new Set([a.rows[0].importKey]));
    expect(b.duplicates).toBe(1);
  });
  it("deux fichiers qui décrivent la même épargne : doublons écartés dans le même envoi, virements appariés une fois", () => {
    const csv = st("REVOLUT-EPARGNE", [tx("2026-10-30", 75000, "À EUR Compte d'épargne", { transfer: true, ref: "2026-10-30 11:28:34|75000|x|0" }), tx("2026-11-01", 4, "Intérêts", { ref: "2026-11-01 07:48:06|4|y|0" })], true);
    const statement = st("REVOLUT-EPARGNE", [tx("2026-10-30", 75000, "Dépôt sur Compte d'épargne", { transfer: true }), tx("2026-11-01", 4, "Intérêts nets versés")], true);
    const current = st("REVOLUT-COURANT", [tx("2026-10-30", -75000, "À EUR Compte d'épargne", { transfer: true })]);
    for (const order of [[current, csv, statement], [statement, current, csv]]) {
      const p = plan(order);
      expect([p.rows.map((r) => r.amountCents).sort((a, b) => a - b), p.duplicates, p.transfers]).toEqual([[-75000, -4], 2, 1]);
    }
  });
  it("les intérêts de la poche d'épargne s'ajoutent à l'épargne (le solde Revolut les compte)", () => {
    const p = plan([st("REVOLUT-EPARGNE", [tx("2026-11-05", 4, "Intérêts nets versés pour Compte d'épargne le 5 nov. 2026")], true)]);
    expect([p.rows[0].amountCents, p.rows[0].categoryId]).toEqual([-4, "sav"]);
  });
});

describe("clés marchand opaques et motifs de règles", () => {
  it("détecte les libellés sans commerce", () => {
    for (const l of ["T C25209001288 28/07 CARTE X308", "2 PAIEMENTS 2811 C25332011563 T"]) expect(isOpaqueKey(merchantKey(l))).toBe(true);
    for (const l of ["TCL LYON 06/01 CARTE X308", "CARREFOUR MARKET VAULX EN VELI 0"]) expect(isOpaqueKey(merchantKey(l))).toBe(false);
  });
  it("un motif ne touche que des mots entiers de la clé", () => {
    expect(keyHasPattern("TCL LYON", "T")).toBe(false);
    expect(keyHasPattern("TCL LYON", "TCL")).toBe(true);
    expect(keyHasPattern("PARIS CARREFOUR MARKET", "CARREFOUR MARKET")).toBe(true);
  });
});
