import { prisma } from "@/lib/db";
import { dedupeKey, merchantKey } from "./normalize";
import { parseOfx, type OfxStatement } from "./ofx";
import { defaultRules, matchRule } from "./rules";

type Kind = "INCOME" | "EXPENSE";
export type Cat = { id: string; name: string; kind: Kind; parentId: string | null };
export type UserRule = { pattern: string; categoryId: string };

/** Catégories par défaut (françaises) → noms des catégories Foyra qui jouent le même rôle. */
const ALIASES: Record<string, string[]> = {
  Logement: ["Housing"], Alimentation: ["Food"], Transports: ["Transport"], Voiture: ["Transport"], Santé: ["Health and hygiene"],
  Abonnements: ["Subscriptions"], "Crédits & prêts": ["Loans"], Revenus: ["Income"], Primes: ["Income"],
};

/** Catégorie du foyer portant ce nom (ou son équivalent), du bon sens, de premier niveau d'abord. */
export function findCategory(cats: Cat[], name: string, kind: Kind): string | null {
  const wanted = [name, ...(ALIASES[name] ?? [])].map((n) => n.toLowerCase());
  const hits = cats.filter((c) => c.kind === kind && wanted.includes(c.name.toLowerCase()));
  return (hits.find((c) => !c.parentId) ?? hits[0])?.id ?? null;
}

/** Règles de l'utilisateur (le motif est contenu dans la clé, le plus long d'abord), puis règles par défaut. */
export function resolveCategory(cats: Cat[], rules: UserRule[], key: string, label: string, signedCents: number): string | null {
  const kind: Kind = signedCents > 0 ? "INCOME" : "EXPENSE";
  const byId = new Map(cats.map((c) => [c.id, c]));
  for (const r of [...rules].sort((a, b) => b.pattern.length - a.pattern.length)) {
    if (key.includes(r.pattern) && byId.get(r.categoryId)?.kind === kind) return r.categoryId;
  }
  const rule = matchRule(defaultRules(), key, label, signedCents);
  return rule ? findCategory(cats, rule.category, kind) : null;
}

const TRANSFER = /^(VIR|VIREMENT|PRLV|VERSEMENT|RETRAIT)\b|\bVIR\b/;
const transferish = (label: string) => TRANSFER.test(label.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase());
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

export type Planned = { importKey: string; bankAccount: string; bookingDate: string; amountCents: number; label: string; categoryId: string | null };
export type Plan = { rows: Planned[]; received: number; duplicates: number; transfers: number };

/**
 * Relevés → opérations à créer. Écartées : celles déjà importées (identifiant bancaire, sinon date + montant + libellé),
 * et les virements entre ses propres comptes (même montant en sens opposé sur deux comptes, ≤ 3 jours d'écart, au moins
 * un libellé de virement) : ce n'est ni une dépense ni un revenu.
 */
export function planImport(statements: OfxStatement[], known: Set<string>, cats: Cat[], rules: UserRule[]): Plan {
  type Item = Planned & { skip?: "dup" | "transfer"; key: string };
  const items: Item[] = [];
  for (const st of statements) {
    const seen = new Map<string, number>();
    const sorted = [...st.transactions].sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.amountCents - b.amountCents || a.label.localeCompare(b.label));
    for (const t of sorted) {
      let importKey: string;
      if (t.ref) importKey = dedupeKey("ref", 0, `${st.accountId}:${t.ref}`, 0);
      else {
        const sig = `${t.bookingDate}|${t.amountCents}|${t.label}`;
        const n = seen.get(sig) ?? 0;
        seen.set(sig, n + 1);
        importKey = dedupeKey(t.bookingDate, t.amountCents, `${st.accountId}:${t.label}`, n);
      }
      const key = merchantKey(t.label);
      items.push({ importKey, bankAccount: st.accountId, bookingDate: t.bookingDate, amountCents: t.amountCents, label: t.label, key, categoryId: null, skip: known.has(importKey) ? "dup" : undefined });
    }
  }
  const fresh = items.filter((i) => !i.skip && i.amountCents !== 0);
  for (const a of fresh) {
    if (a.amountCents <= 0 || a.skip) continue;
    const b = fresh.find((o) => !o.skip && o !== a && o.amountCents === -a.amountCents && o.bankAccount !== a.bankAccount && dayDiff(o.bookingDate, a.bookingDate) <= 3 && (transferish(a.label) || transferish(o.label)));
    if (b) a.skip = b.skip = "transfer";
  }
  const rows = fresh.filter((i) => !i.skip).map(({ key, skip, ...r }) => ({ ...r, categoryId: resolveCategory(cats, rules, key, r.label, r.amountCents) }));
  return { rows, received: items.length, duplicates: items.filter((i) => i.skip === "dup").length, transfers: fresh.filter((i) => i.skip === "transfer").length };
}

export type ImportResult = Plan & { added: number; categorized: number };

/** Importe un fichier OFX (tous les comptes) dans le foyer ; rejouer un fichier qui se chevauche n'ajoute rien de double. */
export async function importOfx(householdId: string, userId: string, data: Uint8Array): Promise<ImportResult> {
  const statements = parseOfx(data);
  const [cats, rules, existing] = await Promise.all([
    prisma.category.findMany({ where: { householdId, archivedAt: null }, select: { id: true, name: true, kind: true, parentId: true } }),
    prisma.categoryRule.findMany({ where: { householdId }, select: { pattern: true, categoryId: true } }),
    prisma.transaction.findMany({ where: { householdId, importKey: { not: null } }, select: { importKey: true } }),
  ]);
  const plan = planImport(statements, new Set(existing.map((e) => e.importKey!)), cats, rules);
  const res = await prisma.transaction.createMany({
    data: plan.rows.map((r) => ({
      householdId, createdById: userId, paidById: userId, kind: r.amountCents > 0 ? "INCOME" : "EXPENSE", amount: Math.abs(r.amountCents),
      occurredOn: new Date(`${r.bookingDate}T00:00:00Z`), note: r.label.slice(0, 500), categoryId: r.categoryId, shared: false,
      importKey: r.importKey, bankAccount: r.bankAccount,
    })),
    skipDuplicates: true,
  });
  return { ...plan, added: res.count, categorized: plan.rows.filter((r) => r.categoryId).length };
}

/** L'utilisateur classe une opération importée : on retient le marchand et on classe ses opérations encore sans catégorie. */
export async function learnRule(householdId: string, transactionId: string): Promise<number> {
  const tx = await prisma.transaction.findFirst({ where: { id: transactionId, householdId, importKey: { not: null } }, select: { note: true, categoryId: true, kind: true } });
  if (!tx?.categoryId || !tx.note) return 0;
  const pattern = merchantKey(tx.note);
  await prisma.categoryRule.upsert({
    where: { householdId_pattern: { householdId, pattern } },
    update: { categoryId: tx.categoryId },
    create: { householdId, pattern, categoryId: tx.categoryId },
  });
  const open = await prisma.transaction.findMany({ where: { householdId, importKey: { not: null }, categoryId: null, kind: tx.kind }, select: { id: true, note: true } });
  const ids = open.filter((o) => o.note && merchantKey(o.note) === pattern).map((o) => o.id);
  return ids.length ? (await prisma.transaction.updateMany({ where: { id: { in: ids }, householdId }, data: { categoryId: tx.categoryId } })).count : 0;
}
