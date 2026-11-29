import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { prisma } from "../db";
import { importOfx, learnRule } from "./import";

const OFX = `OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR\n<BANKACCTFROM><BANKID>1<ACCTID>111</BANKACCTFROM>\n<BANKTRANLIST>\n<STMTTRN><DTPOSTED>20261102<TRNAMT>-12,50<FITID>A1<NAME>PAIEMENT CB ATELIER ZORG 02/11</STMTTRN>\n<STMTTRN><DTPOSTED>20261103<TRNAMT>-9,00<FITID>A2<NAME>PAIEMENT CB ATELIER ZORG 03/11</STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const bytes = () => new Uint8Array(Buffer.from(OFX, "latin1"));

let hh: string, user: string;
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Transaction", "CategoryRule", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "A", email: "a@test.fr", password: "password1" }))!;
  hh = a.householdId;
  user = a.id;
});

describe("importOfx", () => {
  it("importe une fois, puis ignore un fichier rejoué", async () => {
    expect((await importOfx(hh, user, bytes())).added).toBe(2);
    const again = await importOfx(hh, user, bytes());
    expect([again.added, again.duplicates]).toEqual([0, 2]);
    expect(await prisma.transaction.count({ where: { householdId: hh } })).toBe(2);
  });
  it("classer une opération apprend la règle et classe les semblables", async () => {
    await importOfx(hh, user, bytes());
    const cat = await prisma.category.create({ data: { householdId: hh, kind: "EXPENSE", name: "Bakery" } });
    const [first] = await prisma.transaction.findMany({ where: { householdId: hh }, orderBy: { occurredOn: "asc" } });
    await prisma.transaction.update({ where: { id: first.id }, data: { categoryId: cat.id } });
    const n = await learnRule(hh, first.id);
    expect(n).toBe(1);
    expect(await prisma.transaction.count({ where: { householdId: hh, categoryId: cat.id } })).toBe(2);
  });
});
