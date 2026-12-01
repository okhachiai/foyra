import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { prisma } from "../db";
import { reclassifyImported, importFiles, learnRule, type ImportOutcome, type ImportResult } from "./import";
import { syncSalaryBudgets } from "./salary";

const OFX = `OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>1<ACCTID>111</BANKACCTFROM>\n<BANKTRANLIST>\n<STMTTRN><DTPOSTED>20261102<TRNAMT>-12,50<FITID>A1<NAME>PAIEMENT CB ATELIER ZORG 02/11</STMTTRN>\n<STMTTRN><DTPOSTED>20261103<TRNAMT>-9,00<FITID>A2<NAME>PAIEMENT CB ATELIER ZORG 03/11</STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const ofx = (text = OFX, name = "a.ofx") => ({ name, data: new Uint8Array(Buffer.from(text, "latin1")) });
const csv = (text: string, name = "r.csv") => ({ name, data: new Uint8Array(Buffer.from(text)) });
const result = (o: ImportOutcome): ImportResult => { if (!("result" in o)) throw new Error("needs owners"); return o.result; };

let hh: string, user: string, partner: string;
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Transaction", "CategoryRule", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "A", email: "a@test.fr", password: "password1" }))!;
  hh = a.householdId;
  user = a.id;
  partner = (await prisma.user.create({ data: { householdId: hh, email: "b@test.fr", name: "B", passwordHash: "x" } })).id;
});

describe("importFiles", () => {
  it("demande le propriétaire d'un compte inconnu et n'importe rien", async () => {
    const out = await importFiles(hh, user, [ofx()]);
    expect(out).toEqual({ needOwners: [{ number: "111", savings: false }] });
    expect(await prisma.transaction.count()).toBe(0);
    expect(await prisma.bankAccount.count()).toBe(0);
  });
  it("compte personnel : payé par son propriétaire, non partagé", async () => {
    const r = result(await importFiles(hh, user, [ofx()], { "111": partner }));
    expect(r.added).toBe(2);
    const t = await prisma.transaction.findMany({ where: { householdId: hh } });
    expect(t.every((x) => x.paidById === partner && x.shared === false && x.bankAccount === "111")).toBe(true);
    expect(await prisma.bankAccount.findFirst({ where: { number: "111" } })).toMatchObject({ ownerId: partner, kind: "CURRENT" });
  });
  it("compte joint : payé par l'importateur, partagé", async () => {
    await importFiles(hh, user, [ofx()], { "111": "joint" });
    const t = await prisma.transaction.findMany({ where: { householdId: hh } });
    expect(t.every((x) => x.paidById === user && x.shared === true)).toBe(true);
    expect((await prisma.bankAccount.findFirst({ where: { number: "111" } }))!.ownerId).toBeNull();
  });
  it("refuse un propriétaire d'un autre foyer", async () => {
    const h2 = await prisma.household.create({ data: { name: "O" } });
    const other = await prisma.user.create({ data: { householdId: h2.id, email: "o@test.fr", name: "O", passwordHash: "x" } });
    await expect(importFiles(hh, user, [ofx()], { "111": other.id })).rejects.toThrow();
    expect(await prisma.transaction.count({ where: { householdId: hh } })).toBe(0);
  });
  it("importe une fois, puis ignore des fichiers rejoués (compte déjà connu)", async () => {
    expect(result(await importFiles(hh, user, [ofx()], { "111": user })).added).toBe(2);
    const again = result(await importFiles(hh, user, [ofx()]));
    expect([again.added, again.duplicates]).toEqual([0, 2]);
    expect(await prisma.transaction.count({ where: { householdId: hh } })).toBe(2);
  });
  it("une saisie manuelle identique est écrasée par l'import, sans doublon ; un second import ne touche à rien", async () => {
    const m = await prisma.transaction.create({ data: { householdId: hh, createdById: user, paidById: user, kind: "EXPENSE", amount: 1250, occurredOn: new Date("2026-11-02T00:00:00Z"), note: "ma saisie" } });
    const r = result(await importFiles(hh, user, [ofx()], { "111": partner }));
    expect(r.added).toBe(2);
    const all = await prisma.transaction.findMany({ where: { householdId: hh } });
    expect(all).toHaveLength(2);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ note: "PAIEMENT CB ATELIER ZORG 02/11", paidById: partner, bankAccount: "111" });
    expect(all.every((x) => x.importKey)).toBe(true);
    const manual = await prisma.transaction.create({ data: { householdId: hh, createdById: user, paidById: user, kind: "EXPENSE", amount: 777, occurredOn: new Date("2026-11-04T00:00:00Z") } });
    expect(result(await importFiles(hh, user, [ofx()])).added).toBe(0);
    expect(await prisma.transaction.findUniqueOrThrow({ where: { id: manual.id } })).toMatchObject({ importKey: null, amount: 777 });
  });
  it("apparie un débit CIC et une recharge Revolut déposés ensemble", async () => {
    const cic = OFX.replace(/<STMTTRN>.*<\/STMTTRN>\n<STMTTRN>.*?<\/STMTTRN>/s, "<STMTTRN><DTPOSTED>20261102<TRNAMT>-100,00<FITID>B1<NAME>ACHAT SEPA REVOLUT</STMTTRN>");
    const rev = "Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde\nAjout de fonds,Valeur actuelle,2026-11-02 10:00:00,2026-11-02 10:00:01,Recharge via Open Banking,100.00,0.00,EUR,TERMINÉ,100.00\nPaiement par carte,Valeur actuelle,2026-11-03 10:00:00,2026-11-04 10:00:00,Carrefour,-3.80,0.00,EUR,TERMINÉ,96.20\n";
    const r = result(await importFiles(hh, user, [ofx(cic), csv(rev)], { "111": user, "REVOLUT-COURANT": "joint" }));
    expect([r.added, r.transfers]).toEqual([1, 2]);
    expect(await prisma.bankAccount.count()).toBe(2);
  });
  it("classer une opération apprend la règle et classe les semblables", async () => {
    await importFiles(hh, user, [ofx()], { "111": user });
    const cat = await prisma.category.create({ data: { householdId: hh, kind: "EXPENSE", name: "Bakery" } });
    const [first] = await prisma.transaction.findMany({ where: { householdId: hh }, orderBy: { occurredOn: "asc" } });
    await prisma.transaction.update({ where: { id: first.id }, data: { categoryId: cat.id } });
    expect(await learnRule(hh, first.id)).toBe(1);
    expect(await prisma.transaction.count({ where: { householdId: hh, categoryId: cat.id } })).toBe(2);
  });
});

describe("import multi-comptes + budget automatique", () => {
  const stmt = (acct: string, trns: string[]) => `OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>1<ACCTID>${acct}</BANKACCTFROM>\n<BANKTRANLIST>\n${trns.join("\n")}\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const trn = (d: string, amt: string, id: string, name: string) => `<STMTTRN><DTPOSTED>${d}<TRNAMT>${amt}<FITID>${id}<NAME>${name}</STMTTRN>`;
  const REVOLUT = "Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde\nVirement,Valeur actuelle,2026-11-06 10:00:00,2026-11-06 10:00:01,Virement de : PAUL MARTIN,100.00,0.00,EUR,TERMINÉ,100.00\nPaiement par carte,Valeur actuelle,2026-11-07 10:00:00,2026-11-08 10:00:00,Carrefour,-3.80,0.00,EUR,TERMINÉ,96.20\n";
  const files = () => [
    ofx(stmt("111", [trn("20261105", "2000,00", "S1", "VIR SEPA SALAIRE ACME"), trn("20261106", "-100,00", "T1", "VIR REVOLUT")]), "paul.ofx"),
    ofx(stmt("222", [trn("20261110", "1500,00", "S2", "VIR SEPA SALAIRE ZETA")]), "lea.ofx"),
    csv(REVOLUT, "revolut.csv"),
  ];
  const owners = (a: string, b: string) => ({ "111": a, "222": b, "REVOLUT-COURANT": "joint" });

  it("deux salaires CIC + Revolut : un budget brouillon à deux lignes, virement apparié, rejeu sans effet", async () => {
    const today = new Date(Date.UTC(2026, 10, 29));
    const r = result(await importFiles(hh, user, files(), owners(user, partner)));
    expect([r.added, r.transfers]).toEqual([3, 2]); // 2 salaires + Carrefour ; « VIR REVOLUT » et « Virement de » appariés
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 1, completed: 0 });
    const budgets = await prisma.budget.findMany({ where: { householdId: hh }, include: { items: true } });
    expect(budgets).toHaveLength(1);
    expect(budgets[0].status).toBe("DRAFT");
    expect(budgets[0].items.filter((i) => i.bankAccount).map((i) => [i.bankAccount, i.amount]).sort()).toEqual([["111", 200000], ["222", 150000]]);
    const again = result(await importFiles(hh, user, files()));
    expect([again.added, again.duplicates, again.transfers]).toEqual([0, 3, 2]);
    expect(await syncSalaryBudgets(hh, today)).toMatchObject({ created: 0, completed: 0 });
    expect(await prisma.budget.count({ where: { householdId: hh } })).toBe(1);
  });
});

describe("reclassifyImported", () => {
  it("classe les anciennes opérations sans catégorie avec les règles par défaut, pas les autres", async () => {
    const mk = (note: string, kind: "INCOME" | "EXPENSE") => prisma.transaction.create({ data: { householdId: hh, createdById: user, paidById: user, kind, amount: 1000, occurredOn: new Date("2026-11-05T00:00:00Z"), note, importKey: note } });
    const sal = await mk("VIR SEPA SALAIRE ACME", "INCOME"), odd = await mk("XYZ INCONNU", "EXPENSE");
    expect(await reclassifyImported(hh)).toBeGreaterThanOrEqual(1);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: sal.id } })).categoryId).not.toBeNull();
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: odd.id } })).categoryId).toBeNull();
  });
});

describe("épargne Revolut en net", () => {
  const REV = (rows: string) => `Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde\n${rows}`;
  it("total épargné = dépôts + intérêts − retraits ; un retrait n'est pas un revenu du budget", async () => {
    const { getSavings } = await import("../savings");
    const { actualTotals } = await import("../budget");
    const f = csv(REV("Virement,Dépôt,2026-11-02 10:00:00,2026-11-02 10:00:00,À EUR Compte d'épargne,1000.00,0.00,EUR,TERMINÉ,1000.00\nIntérêts,Dépôt,2026-11-03 10:00:00,2026-11-03 10:00:00,Intérêts nets versés,2.00,0.00,EUR,TERMINÉ,1002.00\nVirement,Dépôt,2026-11-04 10:00:00,2026-11-04 10:00:00,Retrait depuis Compte d'épargne,-300.00,0.00,EUR,TERMINÉ,702.00\n"), "rev.csv");
    result(await importFiles(hh, user, [f], { "REVOLUT-EPARGNE": "joint" }));
    // Un virement d'un compte courant vers un livret : épargne ailleurs, pas dans le suivi de la poche Revolut.
    const sav = (await prisma.category.findFirstOrThrow({ where: { householdId: hh, savings: true, parentId: null } })).id;
    await prisma.bankAccount.create({ data: { householdId: hh, number: "CIC1", label: "CIC", ownerId: user } });
    await prisma.transaction.create({ data: { householdId: hh, createdById: user, paidById: user, kind: "EXPENSE", amount: 50000, occurredOn: new Date(Date.UTC(2026, 10, 5)), categoryId: sav, bankAccount: "CIC1", importKey: "cel" } });
    const { series } = await getSavings(hh, new Date(Date.UTC(2026, 10, 1)), 1);
    expect(series.at(-1)!.cumulative).toBe(70200);
    const t = await actualTotals(hh, { start: new Date(Date.UTC(2026, 10, 1)), end: new Date(Date.UTC(2026, 10, 30)) });
    expect([t.savings, t.income]).toEqual([120200, 0]); // le budget déduit aussi le virement CIC vers le livret (argent sorti du disponible)
  });
});
