import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { prisma } from "../db";
import { callTool } from "./tools";
import type { McpContext } from "./tokens";

let ctx: McpContext, other: McpContext, user: string;
const call = async (name: string, args?: unknown, c = ctx) => {
  const r = (await callTool(c, name, args))!;
  const text = r.content[0].text;
  return { error: "isError" in r && r.isError, text, data: "isError" in r ? undefined : JSON.parse(text) };
};
let n = 0;
const tx = (householdId: string, o: Partial<{ note: string; kind: "INCOME" | "EXPENSE"; categoryId: string | null; occurredOn: string }> = {}) =>
  prisma.transaction.create({
    data: { householdId, createdById: user, paidById: user, kind: o.kind ?? "EXPENSE", amount: 1000, occurredOn: new Date(o.occurredOn ?? "2026-11-10"), note: o.note ?? "CB LIDL 0042", categoryId: o.categoryId ?? null, importKey: `k${n++}` },
  });

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "ApiToken", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "A", email: "a@test.fr", password: "password1" }))!;
  user = a.id;
  ctx = { householdId: a.householdId, userId: a.id, timezone: "Europe/Paris" };
  const h2 = await prisma.household.create({ data: { name: "Autre" } });
  const u2 = await prisma.user.create({ data: { householdId: h2.id, name: "B", email: "b@test.fr", passwordHash: "x" } });
  other = { householdId: h2.id, userId: u2.id, timezone: "Europe/Paris" };
});

const cat = (name: string, kind: "INCOME" | "EXPENSE" = "EXPENSE", householdId = ctx.householdId) =>
  prisma.category.create({ data: { householdId, name, kind } });

describe("outils MCP", () => {
  it("list_categories : catégories du foyer seulement", async () => {
    await cat("Courses");
    await cat("Secret", "EXPENSE", other.householdId);
    const r = await call("list_categories");
    expect(r.data.map((c: { name: string }) => c.name)).toContain("Courses");
    expect(r.text).not.toContain("Secret");
  });
  it("list_merchants_to_categorize : regroupe, sans montant, signale les personnels", async () => {
    await tx(ctx.householdId, { note: "CB LIDL 0042" });
    await tx(ctx.householdId, { note: "CB LIDL 0043", occurredOn: "2026-11-20" });
    await tx(ctx.householdId, { note: "VIR M DUPONT" });
    const { data, text } = await call("list_merchants_to_categorize");
    expect(data.total).toBe(2);
    expect(data.merchants[0]).toMatchObject({ count: 2, firstDate: "2026-11-10", lastDate: "2026-11-20", personal: false });
    expect(data.merchants.find((m: { personal: boolean }) => m.personal)).toBeTruthy();
    expect(text).not.toContain("amount");
  });
  it("list_transactions : filtres, pagination, isolation", async () => {
    const c = await cat("Courses");
    await tx(ctx.householdId, { note: "LIDL", categoryId: c.id });
    await tx(ctx.householdId, { note: "AUTRE", occurredOn: "2026-10-01" });
    await tx(other.householdId, { note: "LIDL ETRANGER" });
    expect((await call("list_transactions")).data).toHaveLength(2);
    expect((await call("list_transactions", { uncategorized: true })).data.map((t: { note: string }) => t.note)).toEqual(["AUTRE"]);
    expect((await call("list_transactions", { search: "lidl" })).data).toHaveLength(1);
    expect((await call("list_transactions", { from: "2026-11-01" })).data).toHaveLength(1);
    expect((await call("list_transactions", { limit: 1, offset: 1 })).data).toHaveLength(1);
    expect((await call("list_transactions", { limit: 1000 })).error).toBe(true);
    expect((await call("list_transactions", { from: "demain" })).error).toBe(true);
  });
  it("categorize_merchant : classe, retient la règle, refuse une catégorie étrangère ou archivée", async () => {
    const c = await cat("Courses");
    await tx(ctx.householdId, { note: "CB LIDL 0042" });
    await tx(ctx.householdId, { note: "CB LIDL 0043" });
    const { key } = (await call("list_merchants_to_categorize")).data.merchants[0];
    expect((await call("categorize_merchant", { key, categoryId: c.id })).data).toEqual({ classified: 2 });
    expect(await prisma.categoryRule.count({ where: { householdId: ctx.householdId, pattern: key } })).toBe(1);
    const foreign = await cat("Ailleurs", "EXPENSE", other.householdId);
    expect((await call("categorize_merchant", { key, categoryId: foreign.id })).error).toBe(true);
    const old = await prisma.category.create({ data: { householdId: ctx.householdId, name: "Vieux", kind: "EXPENSE", archivedAt: new Date() } });
    expect((await call("categorize_merchant", { key, categoryId: old.id })).error).toBe(true);
  });
  it("categorize_transactions : classe, liste mauvais sens et inconnus, ignore l'autre foyer", async () => {
    const c = await cat("Courses");
    const a = await tx(ctx.householdId), inc = await tx(ctx.householdId, { kind: "INCOME" }), foreign = await tx(other.householdId);
    const r = await call("categorize_transactions", { ids: [a.id, inc.id, foreign.id, "nope"], categoryId: c.id });
    expect(r.data).toEqual({ classified: 1, wrongKind: [inc.id], notFound: [foreign.id, "nope"] });
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: foreign.id } })).categoryId).toBeNull();
    expect((await call("categorize_transactions", { ids: [], categoryId: c.id })).error).toBe(true);
    expect((await call("categorize_transactions", { ids: Array(201).fill("x"), categoryId: c.id })).error).toBe(true);
  });
  it("create_category : racine, sous-catégorie, doublon et parent étranger", async () => {
    const r = (await call("create_category", { name: "Loisirs", kind: "EXPENSE" })).data;
    expect(r).toMatchObject({ name: "Loisirs", kind: "EXPENSE", parentId: null });
    const sub = (await call("create_category", { name: "Cinéma", kind: "EXPENSE", parentId: r.id })).data;
    expect(sub.parentId).toBe(r.id);
    expect((await call("create_category", { name: "Loisirs", kind: "EXPENSE" })).error).toBe(true);
    expect((await call("create_category", { name: "X", kind: "EXPENSE", parentId: sub.id })).error).toBe(true);
    const foreign = await cat("Ailleurs", "EXPENSE", other.householdId);
    expect((await call("create_category", { name: "Y", kind: "EXPENSE", parentId: foreign.id })).error).toBe(true);
    expect((await call("create_category", { name: "Z", kind: "AUTRE" })).error).toBe(true);
  });
  it("update_transaction : catégorie, note, partage ; refuse l'autre foyer", async () => {
    const c = await cat("Courses");
    const t = await tx(ctx.householdId);
    const r = await call("update_transaction", { id: t.id, categoryId: c.id, note: "Lidl", shared: false });
    expect(r.data).toMatchObject({ categoryId: c.id, note: "Lidl", shared: false });
    expect((await call("update_transaction", { id: t.id, categoryId: null })).data.categoryId).toBeNull();
    expect((await call("update_transaction", { id: t.id }, other)).error).toBe(true);
    expect((await call("update_transaction", { id: t.id, categoryId: 5 })).error).toBe(true);
  });
  it("outil inconnu → null ; arguments non objet → erreur", async () => {
    expect(await callTool(ctx, "nope", {})).toBeNull();
    expect((await call("list_categories", [])).error).toBe(true);
  });
});

describe("clés opaques", () => {
  it("signalées et refusées pour une règle", async () => {
    await tx(ctx.householdId, { note: "T C25209001288 28/07 CARTE X308" });
    const c = await cat("Test opaque");
    const m = (await call("list_merchants_to_categorize")).data.merchants[0];
    expect(m.opaque).toBe(true);
    const r = await call("categorize_merchant", { key: m.key, categoryId: c.id });
    expect(r.error).toBe(true);
    expect(await prisma.categoryRule.count()).toBe(0);
  });
});
