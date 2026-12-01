import { prisma } from "../db";
import { categorizeMerchant, transferish } from "../bank/import";
import { isOpaqueKey, merchantKey } from "../bank/normalize";
import { syncSalaryBudgets } from "../bank/salary";
import { createCategory, listCategories } from "../categories";
import { formatDay, LedgerError, NotFoundError, parseDay, todayIn, updateEntry } from "../ledger";
import type { McpContext } from "./tokens";

/** Erreur renvoyée à l'IA (`isError`), jamais une exception HTTP. */
export class McpToolError extends Error {}

type Args = Record<string, unknown>;
type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; run: (ctx: McpContext, a: Args) => Promise<unknown> };

const bad = (m: string): never => { throw new McpToolError(m); };
const str = (a: Args, k: string, { max = 200, required = true } = {}) => {
  const v = a[k];
  if (v === undefined || v === null) return required ? bad(`"${k}" is required.`) : undefined;
  if (typeof v !== "string" || (required && !v.trim()) || v.length > max) return bad(`"${k}" must be a string of at most ${max} characters.`);
  return v;
};
const int = (a: Args, k: string, def: number, min: number, max: number) => {
  const v = a[k];
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return bad(`"${k}" must be an integer between ${min} and ${max}.`);
  return v;
};
const bool = (a: Args, k: string) => {
  const v = a[k];
  if (v === undefined) return undefined;
  return typeof v === "boolean" ? v : bad(`"${k}" must be a boolean.`);
};
const day = (a: Args, k: string) => {
  const v = str(a, k, { max: 10, required: false });
  if (v === undefined) return undefined;
  return parseDay(v) ?? bad(`"${k}" must be a date YYYY-MM-DD.`);
};
const kindOf = (v: unknown) => (v === "INCOME" || v === "EXPENSE" ? v : bad(`"kind" must be INCOME or EXPENSE.`));

/** Catégorie du foyer, active ; sinon erreur lisible. */
async function category(householdId: string, id: string) {
  const c = await prisma.category.findFirst({ where: { id, householdId }, select: { id: true, kind: true, archivedAt: true } });
  if (!c) return bad("Unknown category.");
  if (c.archivedAt) return bad("This category is archived.");
  return c;
}

/** Un revenu classé peut être un salaire : synchronise les budgets brouillons. */
const resync = (ctx: McpContext) => syncSalaryBudgets(ctx.householdId, parseDay(todayIn(ctx.timezone))!);

const txRow = (t: { id: string; occurredOn: Date; kind: string; amount: number; note: string | null; categoryId: string | null; shared: boolean; paidBy: { name: string }; bankAccount: string | null }) => ({
  id: t.id, date: formatDay(t.occurredOn), kind: t.kind, amount: t.amount, note: t.note, categoryId: t.categoryId, shared: t.shared, paidBy: t.paidBy.name, bankAccount: t.bankAccount,
});

export const TOOLS: Tool[] = [
  {
    name: "list_categories",
    description: "Categories of the household (two levels) with their id and kind (INCOME or EXPENSE). Call first: category ids are needed by the other tools.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async ({ householdId }) =>
      (await listCategories(householdId)).map((c) => ({ id: c.id, name: c.name, kind: c.kind, children: c.children.map((s) => ({ id: s.id, name: s.name })) })),
  },
  {
    name: "list_merchants_to_categorize",
    description: "Uncategorised operations grouped by normalised merchant key (no amounts). `personal` true = transfer from a person or cheque: ask the user instead of guessing. `opaque` true = label without merchant name (cannot be a rule): use list_transactions + categorize_transactions, or ask the user.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 50 } }, additionalProperties: false },
    run: async ({ householdId }, a) => {
      const limit = int(a, "limit", 50, 1, 100);
      const rows = await prisma.transaction.findMany({ where: { householdId, categoryId: null, note: { not: null } }, select: { note: true, kind: true, occurredOn: true }, orderBy: { occurredOn: "desc" } });
      const groups = new Map<string, { key: string; label: string; kind: string; count: number; firstDate: string; lastDate: string; personal: boolean; opaque: boolean }>();
      for (const r of rows) {
        const key = merchantKey(r.note!), id = `${r.kind}:${key}`, d = formatDay(r.occurredOn);
        const g = groups.get(id);
        if (!g) groups.set(id, { key, label: r.note!, kind: r.kind, count: 1, firstDate: d, lastDate: d, personal: transferish(r.note!), opaque: isOpaqueKey(key) });
        else { g.count++; if (d < g.firstDate) g.firstDate = d; }
      }
      const all = [...groups.values()].sort((x, y) => y.count - x.count);
      return { total: all.length, merchants: all.slice(0, limit) };
    },
  },
  {
    name: "list_transactions",
    description: "Operations, newest first. Amounts are in cents (always positive; `kind` gives the direction). Filters: from/to (YYYY-MM-DD), categoryId, uncategorized, search (in the label).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string" }, to: { type: "string" }, categoryId: { type: "string" }, uncategorized: { type: "boolean" }, search: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 50 }, offset: { type: "integer", minimum: 0, default: 0 },
      },
      additionalProperties: false,
    },
    run: async ({ householdId }, a) => {
      const from = day(a, "from"), to = day(a, "to"), search = str(a, "search", { required: false }), categoryId = str(a, "categoryId", { required: false });
      const rows = await prisma.transaction.findMany({
        where: {
          householdId,
          ...(from || to ? { occurredOn: { ...(from && { gte: from }), ...(to && { lte: to }) } } : {}),
          ...(bool(a, "uncategorized") ? { categoryId: null } : categoryId ? { categoryId } : {}),
          ...(search ? { note: { contains: search, mode: "insensitive" as const } } : {}),
        },
        include: { paidBy: { select: { name: true } } },
        orderBy: [{ occurredOn: "desc" }, { id: "asc" }],
        take: int(a, "limit", 50, 1, 100),
        skip: int(a, "offset", 0, 0, 1_000_000),
      });
      return rows.map(txRow);
    },
  },
  {
    name: "categorize_merchant",
    description: "Classify every uncategorised operation of a merchant (key from list_merchants_to_categorize) and remember the choice: future imports of this merchant get the same category.",
    inputSchema: { type: "object", properties: { key: { type: "string" }, categoryId: { type: "string" } }, required: ["key", "categoryId"], additionalProperties: false },
    run: async (ctx, a) => {
      const key = str(a, "key")!;
      if (isOpaqueKey(key)) bad("This key has no merchant name: use categorize_transactions with ids instead.");
      const cat = await category(ctx.householdId, str(a, "categoryId")!);
      const classified = await categorizeMerchant(ctx.householdId, key, cat.id, cat.kind);
      if (cat.kind === "INCOME") await resync(ctx);
      return { classified };
    },
  },
  {
    name: "categorize_transactions",
    description: "Set one category on up to 200 operations by id. Operations of another kind (income vs expense) than the category are rejected and listed.",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 200 }, categoryId: { type: "string" } }, required: ["ids", "categoryId"], additionalProperties: false },
    run: async (ctx, a) => {
      const ids = a.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some((i) => typeof i !== "string")) bad(`"ids" must be 1 to 200 strings.`);
      const unique = [...new Set(ids as string[])];
      const cat = await category(ctx.householdId, str(a, "categoryId")!);
      const found = await prisma.transaction.findMany({ where: { householdId: ctx.householdId, id: { in: unique } }, select: { id: true, kind: true } });
      const ok = found.filter((t) => t.kind === cat.kind).map((t) => t.id);
      const known = new Set(found.map((t) => t.id));
      if (ok.length) await prisma.transaction.updateMany({ where: { householdId: ctx.householdId, id: { in: ok } }, data: { categoryId: cat.id } });
      if (ok.length && cat.kind === "INCOME") await resync(ctx);
      return { classified: ok.length, wrongKind: found.filter((t) => t.kind !== cat.kind).map((t) => t.id), notFound: unique.filter((i) => !known.has(i)) };
    },
  },
  {
    name: "create_category",
    description: "Create a category (only if none fits). With parentId it becomes a subcategory and inherits the parent's kind; two levels maximum.",
    inputSchema: { type: "object", properties: { name: { type: "string", maxLength: 80 }, kind: { type: "string", enum: ["INCOME", "EXPENSE"] }, parentId: { type: "string" } }, required: ["name", "kind"], additionalProperties: false },
    run: async ({ householdId }, a) => {
      const c = await createCategory(householdId, {
        name: str(a, "name", { max: 80 })!.trim(), kind: kindOf(a.kind), parentId: str(a, "parentId", { required: false }) ?? null,
        enabled: true, recurring: true, isTemplate: false, sortOrder: 0,
      });
      return { id: c.id, name: c.name, kind: c.kind, parentId: c.parentId };
    },
  },
  {
    name: "update_transaction",
    description: "Edit one operation: category, label (note) and/or shared (common to the household). Amount, date and kind cannot be changed here.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, categoryId: { type: ["string", "null"] }, note: { type: ["string", "null"], maxLength: 500 }, shared: { type: "boolean" } }, required: ["id"], additionalProperties: false },
    run: async (ctx, a) => {
      const id = str(a, "id")!;
      const cur = await prisma.transaction.findFirst({ where: { id, householdId: ctx.householdId } });
      if (!cur) return bad("Unknown transaction.");
      const categoryId = a.categoryId === undefined ? cur.categoryId : a.categoryId === null ? null : (await category(ctx.householdId, str(a, "categoryId")!)).id;
      const note = a.note === undefined ? cur.note : a.note === null ? null : str(a, "note", { max: 500, required: false })!;
      const t = await updateEntry(ctx.householdId, id, {
        kind: cur.kind, amount: cur.amount, occurredOn: cur.occurredOn, paidById: cur.paidById, note, categoryId, shared: bool(a, "shared") ?? cur.shared,
      });
      if (cur.kind === "INCOME" && categoryId && categoryId !== cur.categoryId) await resync(ctx);
      return { id: t.id, categoryId: t.categoryId, note: t.note, shared: t.shared };
    },
  },
];

/** Exécute un outil ; toute erreur métier devient un résultat `isError`, le reste remonte (500). */
export async function callTool(ctx: McpContext, name: string, args: unknown) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  try {
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) bad("Arguments must be an object.");
    const out = await tool.run(ctx, (args ?? {}) as Args);
    return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
  } catch (e) {
    if (e instanceof McpToolError || e instanceof LedgerError) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
    if (e instanceof NotFoundError) return { isError: true, content: [{ type: "text" as const, text: "Not found." }] };
    throw e;
  }
}
