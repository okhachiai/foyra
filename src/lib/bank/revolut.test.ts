import { describe, expect, it } from "vitest";
import { OfxFormatError } from "./ofx";
import { isRevolut, parseRevolut } from "./revolut";
import { parseCsv } from "./csv";

const CURRENT = `Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde
Virement,Valeur actuelle,2026-10-30 11:19:26,2026-10-30 11:19:26,Virement de : PAUL MARTIN,750.00,0.00,EUR,TERMINÉ,750.00
Paiement par carte,Valeur actuelle,2026-11-02 17:40:33,2026-11-03 12:29:27,Carrefour,-3.80,0.00,EUR,TERMINÉ,367.18
Paiement par carte,Valeur actuelle,2026-11-02 17:40:34,2026-11-03 12:29:28,Carrefour,-3.80,0.00,EUR,TERMINÉ,363.38
Paiement par carte,Valeur actuelle,2025-01-01 20:19:30,,Amazon Web Services,-1.00,0.00,EUR,RENVOYÉ,
Paiement par carte,Valeur actuelle,2026-11-03 10:00:00,2026-11-03 10:00:00,Shop US,-5.00,0.00,USD,TERMINÉ,
Ajout de fonds,Valeur actuelle,2026-10-30 11:24:54,2026-10-30 11:26:06,Recharge via Open Banking,750.00,0.00,EUR,TERMINÉ,1500.00
Virement,Valeur actuelle,2026-10-30 11:28:34,2026-10-30 11:28:34,À EUR Compte d'épargne,-750.00,0.00,EUR,TERMINÉ,750.00
Virement,Dépôt,2026-10-30 11:28:34,2026-10-30 11:28:34,À EUR Compte d'épargne,750.00,0.00,EUR,TERMINÉ,750.00
Intérêts,Dépôt,2026-11-01 07:48:06,2026-11-01 07:48:06,"Intérêts nets versés pour Compte d&#39;épargne le Nov 1, 2026",0.06,0.02,EUR,TERMINÉ,751.00
`;
const EN = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
Card Payment,Current,2026-11-02 17:40:33,2026-11-03 12:29:27,Carrefour,-3.80,0.00,EUR,COMPLETED,367.18
Transfer,Savings,2026-10-30 11:28:34,2026-10-30 11:28:34,To EUR Savings,750.00,0.00,EUR,COMPLETED,750.00
Card Payment,Current,2026-11-04 10:00:00,,Pending shop,-2.00,0.00,EUR,PENDING,
`;
const SAVINGS = `Date,Description,Intérêts bruts,Argent entrant,Argent sortant,Solde
30 oct. 2026,Dépôt sur Compte d&#39;épargne,,"1 450,00€",,"1 450,00€"
1 nov. 2026,Intérêts nets versés pour Compte d&#39;épargne le 1 nov. 2026,1.00%,"0,04€",,"2 200,85€"
27 nov. 2026,Retrait depuis Compte d&#39;épargne,,,"270,00€","3 548,85€"
`;
const by = (sts: ReturnType<typeof parseRevolut>, id: string) => sts.find((s) => s.accountId === id)!;

describe("parseRevolut — compte courant", () => {
  const sts = parseRevolut(CURRENT);
  it("sépare le courant et l'épargne", () => {
    expect(sts.map((s) => s.accountId).sort()).toEqual(["REVOLUT-COURANT", "REVOLUT-EPARGNE"]);
    expect(by(sts, "REVOLUT-EPARGNE").savings).toBe(true);
    expect(by(sts, "REVOLUT-COURANT").savings).toBeFalsy();
  });
  it("lit montant, date de début et refs distinctes pour deux lignes semblables", () => {
    const cards = by(sts, "REVOLUT-COURANT").transactions.filter((t) => t.label === "Carrefour");
    expect(cards.map((t) => [t.bookingDate, t.amountCents, t.transfer])).toEqual([["2026-11-02", -380, undefined], ["2026-11-02", -380, undefined]]);
    expect(new Set(cards.map((t) => t.ref)).size).toBe(2);
  });
  it("marque les virements et recharges", () => {
    const t = by(sts, "REVOLUT-COURANT").transactions;
    expect(t.filter((x) => x.transfer).map((x) => x.amountCents).sort((a, b) => a - b)).toEqual([-75000, 75000, 75000]);
    expect(by(sts, "REVOLUT-EPARGNE").transactions.find((x) => x.amountCents === 75000)!.transfer).toBe(true);
  });
  it("net = montant − frais, entités décodées", () => {
    const i = by(sts, "REVOLUT-EPARGNE").transactions.find((x) => x.label.startsWith("Intérêts"))!;
    expect(i.amountCents).toBe(4);
    expect(i.label).toContain("d'épargne");
    expect(i.transfer).toBeFalsy();
  });
  it("écarte RENVOYÉ et les autres devises", () => {
    const labels = sts.flatMap((s) => s.transactions.map((t) => t.label));
    expect(labels).not.toContain("Amazon Web Services");
    expect(labels).not.toContain("Shop US");
  });
  it("lit l'export anglais", () => {
    const e = parseRevolut(EN);
    expect(by(e, "REVOLUT-COURANT").transactions.map((t) => t.amountCents)).toEqual([-380]);
    expect(by(e, "REVOLUT-EPARGNE").transactions[0].transfer).toBe(true);
  });
});

describe("parseRevolut — relevé d'épargne", () => {
  const st = by(parseRevolut(SAVINGS), "REVOLUT-EPARGNE");
  it("lit dates, montants, entités", () => {
    expect(st.savings).toBe(true);
    expect(st.transactions.map((t) => [t.bookingDate, t.amountCents])).toEqual([["2026-10-30", 145000], ["2026-11-01", 4], ["2026-11-27", -27000]]);
    expect(st.transactions[0].label).toBe("Dépôt sur Compte d'épargne");
  });
  it("virements = dépôts et retraits, pas les intérêts", () => {
    expect(st.transactions.map((t) => !!t.transfer)).toEqual([true, false, true]);
  });
});

describe("détection", () => {
  it("rejette un CSV qui n'est pas Revolut", () => {
    expect(isRevolut(parseCsv("a,b\n1,2"))).toBe(false);
    expect(() => parseRevolut("a,b\n1,2")).toThrow(OfxFormatError);
  });
});
