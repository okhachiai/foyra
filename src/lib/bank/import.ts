import { prisma } from "@/lib/db";
import { dedupeKey, isOpaqueKey, keyHasPattern, merchantKey } from "./normalize";
import { createDefaultCategories } from "../categories";
import { savingsCategory } from "../savings";
import { LedgerError } from "../ledger";
import type { OfxStatement } from "./ofx";
import { readStatements, type StatementFile } from "./read";
import { defaultRules, matchRule } from "./rules";

type Kind = "INCOME" | "EXPENSE";
export type Cat = { id: string; name: string; kind: Kind; parentId: string | null; savings?: boolean };
export type UserRule = { pattern: string; categoryId: string };

/** Catégories par défaut (françaises) → noms des catégories Foyra qui jouent le même rôle. */
const ALIASES: Record<string, string[]> = {
  Logement: ["Housing"], Alimentation: ["Food"], Transports: ["Transport"], Voiture: ["Transport"], Santé: ["Health and hygiene", "Santé et hygiène"], "Restaurants & sorties": ["Sorties"],
  Abonnements: ["Subscriptions"], "Crédits & prêts": ["Loans", "Crédits"], Revenus: ["Income"], Primes: ["Income"],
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
    if (keyHasPattern(key, r.pattern) && byId.get(r.categoryId)?.kind === kind) return r.categoryId;
  }
  const rule = matchRule(defaultRules(), key, label, signedCents);
  return rule ? findCategory(cats, rule.category, kind) : null;
}

const TRANSFER = /^(VIR|VIREMENT|PRLV|VERSEMENT|RETRAIT)\b|\bVIR\b/;
export const transferish = (label: string) => TRANSFER.test(label.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase());
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

export type Planned = { importKey: string; bankAccount: string; bookingDate: string; amountCents: number; label: string; categoryId: string | null };
export type Plan = { rows: Planned[]; received: number; duplicates: number; transfers: number };

/**
 * Relevés → opérations à créer. Écartées : celles déjà importées (identifiant bancaire, sinon date + montant + libellé),
 * et les virements entre ses propres comptes (même montant en sens opposé sur deux comptes, ≤ 3 jours d'écart, au moins
 * un libellé de virement) : ce n'est ni une dépense ni un revenu.
 */
export function planImport(statements: OfxStatement[], known: Set<string>, cats: Cat[], rules: UserRule[]): Plan {
  type Item = Planned & { skip?: "dup" | "transfer"; key: string; transfer?: boolean; savings?: boolean };
  const items: Item[] = [];
  const planned = new Set<string>(); // deux fichiers peuvent décrire la même opération (CSV courant + relevé d'épargne)
  for (const st of statements) {
    const seen = new Map<string, number>();
    const sorted = [...st.transactions].sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.amountCents - b.amountCents || a.label.localeCompare(b.label));
    for (const t of sorted) {
      let importKey: string;
      if (st.savings) {
        // Épargne Revolut : le CSV courant (avec heure) et le relevé d'épargne (sans heure) décrivent les mêmes opérations : clé = jour + montant.
        const sig = `${t.bookingDate}|${t.amountCents}`;
        const n = seen.get(sig) ?? 0;
        seen.set(sig, n + 1);
        importKey = dedupeKey(t.bookingDate, t.amountCents, st.accountId, n);
      } else if (t.ref) importKey = dedupeKey("ref", 0, `${st.accountId}:${t.ref}`, 0);
      else {
        const sig = `${t.bookingDate}|${t.amountCents}|${t.label}`;
        const n = seen.get(sig) ?? 0;
        seen.set(sig, n + 1);
        importKey = dedupeKey(t.bookingDate, t.amountCents, `${st.accountId}:${t.label}`, n);
      }
      const key = merchantKey(t.label);
      items.push({ importKey, bankAccount: st.accountId, bookingDate: t.bookingDate, amountCents: t.amountCents, label: t.label, key, transfer: t.transfer, savings: !!st.savings, categoryId: null, skip: known.has(importKey) || planned.has(importKey) ? "dup" : undefined });
      planned.add(importKey);
    }
  }
  const fresh = items.filter((i) => !i.skip && i.amountCents !== 0);
  for (const a of fresh) {
    if (a.amountCents <= 0 || a.skip) continue;
    const b = fresh.find((o) => !o.skip && o !== a && o.amountCents === -a.amountCents && o.bankAccount !== a.bankAccount && dayDiff(o.bookingDate, a.bookingDate) <= 3 && (a.transfer || o.transfer || transferish(a.label) || transferish(o.label)));
    if (b) for (const x of [a, b]) if (!x.savings) x.skip = "transfer"; // le côté poche d'épargne reste : c'est lui qui compte comme épargne
  }
  // Poche d'épargne Revolut : tout y est de l'épargne, en net. Dépôt ou intérêt = versement (dépense « Épargne »), retrait = retour (revenu « Épargne », en négatif du total épargné).
  for (const i of fresh) if (i.savings && !i.skip) i.amountCents = -i.amountCents;
  const savingsId = cats.find((c) => c.savings && !c.parentId)?.id ?? null;
  const rows = fresh.filter((i) => !i.skip).map(({ key, skip, transfer, savings, ...r }) => ({ ...r, categoryId: savings && savingsId ? savingsId : resolveCategory(cats, rules, key, r.label, r.amountCents) }));
  return { rows, received: items.length, duplicates: items.filter((i) => i.skip === "dup").length, transfers: fresh.filter((i) => i.skip === "transfer").length };
}

export type ImportResult = Plan & { added: number; categorized: number; accountsCreated: number };
export type AccountNeed = { number: string; savings: boolean };
/** `needOwners` : des comptes sont inconnus, rien n'a été importé ; à renvoyer avec `owners` (numéro → id du membre, ou "joint"). */
export type ImportOutcome = { needOwners: AccountNeed[] } | { result: ImportResult };

const LABELS: Record<string, string> = { "REVOLUT-COURANT": "Revolut", "REVOLUT-EPARGNE": "Revolut épargne" };

/**
 * Importe des fichiers (OFX, CSV Revolut) dans le foyer ; rejouer des fichiers qui se chevauchent n'ajoute rien de double.
 * Un compte jamais vu doit recevoir un propriétaire : compte perso = payé par lui et non partagé ; joint = payé par l'importateur, partagé.
 */
export async function importFiles(householdId: string, userId: string, files: StatementFile[], owners: Record<string, string> = {}): Promise<ImportOutcome> {
  const statements = readStatements(files);
  const [accounts, members] = await Promise.all([
    prisma.bankAccount.findMany({ where: { householdId } }),
    prisma.user.findMany({ where: { householdId }, select: { id: true } }),
  ]);
  const known = new Map(accounts.map((a) => [a.number, a]));
  const fresh = [...new Map(statements.filter((s) => !known.has(s.accountId)).map((s) => [s.accountId, s])).values()];
  const missing = fresh.filter((s) => !owners[s.accountId]);
  if (missing.length) return { needOwners: missing.map((s) => ({ number: s.accountId, savings: !!s.savings })) };
  const memberIds = new Set(members.map((m) => m.id));
  for (const s of fresh) {
    if (owners[s.accountId] !== "joint" && !memberIds.has(owners[s.accountId])) throw new LedgerError("This account owner is not a member of the household.");
  }
  if (!(await prisma.category.count({ where: { householdId } }))) await createDefaultCategories(prisma, householdId); // sans catégories rien n'est classé
  if (statements.some((st) => st.savings)) await savingsCategory(householdId); // la poche d'épargne se range dans la catégorie d'épargne
  const [cats, rules, existing] = await Promise.all([
    prisma.category.findMany({ where: { householdId, archivedAt: null }, select: { id: true, name: true, kind: true, parentId: true, savings: true } }),
    prisma.categoryRule.findMany({ where: { householdId }, select: { pattern: true, categoryId: true } }),
    prisma.transaction.findMany({ where: { householdId, importKey: { not: null } }, select: { importKey: true } }),
  ]);
  const plan = planImport(statements, new Set(existing.map((e) => e.importKey!)), cats, rules);
  const added = await prisma.$transaction(async (tx) => {
    for (const s of fresh) {
      const ownerId = owners[s.accountId] === "joint" ? null : owners[s.accountId];
      const a = await tx.bankAccount.create({ data: { householdId, number: s.accountId, label: LABELS[s.accountId] ?? s.accountId, kind: s.savings ? "SAVINGS" : "CURRENT", ownerId } });
      known.set(a.number, a);
    }
    const rows = plan.rows.map((r) => {
      const owner = known.get(r.bankAccount)?.ownerId ?? null;
      return {
        householdId, createdById: userId, paidById: owner ?? userId, shared: !owner, kind: (r.amountCents > 0 ? "INCOME" : "EXPENSE") as Kind, amount: Math.abs(r.amountCents),
        occurredOn: new Date(`${r.bookingDate}T00:00:00Z`), note: r.label.slice(0, 500), categoryId: r.categoryId, importKey: r.importKey, bankAccount: r.bankAccount,
      };
    });
    // Une opération saisie à la main (même jour, sens et montant) est écrasée par celle du relevé : mise à jour sur place, ses liens (charge fixe, remboursement) restent.
    const manual = await tx.transaction.findMany({ where: { householdId, importKey: null, occurredOn: { in: rows.map((r) => r.occurredOn) } }, select: { id: true, kind: true, amount: true, occurredOn: true } });
    const toCreate: typeof rows = [];
    let replaced = 0;
    for (const r of rows) {
      const i = manual.findIndex((m) => m.kind === r.kind && m.amount === r.amount && m.occurredOn.getTime() === r.occurredOn.getTime());
      if (i < 0) { toCreate.push(r); continue; }
      const [m] = manual.splice(i, 1); // une saisie ne remplace qu'une seule opération importée
      const { householdId: _h, createdById: _c, ...data } = r;
      await tx.transaction.update({ where: { id: m.id }, data });
      replaced++;
    }
    const res = await tx.transaction.createMany({ data: toCreate, skipDuplicates: true });
    return res.count + replaced;
  });
  await reclassifyImported(householdId); // opérations d'imports plus anciens restées sans catégorie
  return { result: { ...plan, added, categorized: plan.rows.filter((r) => r.categoryId).length, accountsCreated: fresh.length } };
}

/** Classe les opérations importées encore sans catégorie avec les règles (apprises, puis par défaut). Renvoie le nombre classé. */
export async function reclassifyImported(householdId: string): Promise<number> {
  const [cats, rules, open] = await Promise.all([
    prisma.category.findMany({ where: { householdId, archivedAt: null }, select: { id: true, name: true, kind: true, parentId: true } }),
    prisma.categoryRule.findMany({ where: { householdId }, select: { pattern: true, categoryId: true } }),
    prisma.transaction.findMany({ where: { householdId, importKey: { not: null }, categoryId: null }, select: { id: true, note: true, kind: true, amount: true } }),
  ]);
  const byCat = new Map<string, string[]>();
  for (const t of open) {
    if (!t.note) continue;
    const id = resolveCategory(cats, rules, merchantKey(t.note), t.note, t.kind === "INCOME" ? t.amount : -t.amount);
    if (id) byCat.set(id, [...(byCat.get(id) ?? []), t.id]);
  }
  let n = 0;
  for (const [categoryId, ids] of byCat) n += (await prisma.transaction.updateMany({ where: { id: { in: ids }, householdId }, data: { categoryId } })).count;
  return n;
}

/** Retient le marchand (clé normalisée) → catégorie, et classe ses opérations importées encore sans catégorie, du même sens. */
export async function categorizeMerchant(householdId: string, pattern: string, categoryId: string, kind: Kind): Promise<number> {
  await prisma.categoryRule.upsert({
    where: { householdId_pattern: { householdId, pattern } },
    update: { categoryId },
    create: { householdId, pattern, categoryId },
  });
  const open = await prisma.transaction.findMany({ where: { householdId, importKey: { not: null }, categoryId: null, kind }, select: { id: true, note: true } });
  const ids = open.filter((o) => o.note && merchantKey(o.note) === pattern).map((o) => o.id);
  return ids.length ? (await prisma.transaction.updateMany({ where: { id: { in: ids }, householdId }, data: { categoryId } })).count : 0;
}

/** L'utilisateur classe une opération importée : on retient le marchand et on classe ses opérations encore sans catégorie. */
export async function learnRule(householdId: string, transactionId: string): Promise<number> {
  const tx = await prisma.transaction.findFirst({ where: { id: transactionId, householdId, importKey: { not: null } }, select: { note: true, categoryId: true, kind: true } });
  if (!tx?.categoryId || !tx.note) return 0;
  if (isOpaqueKey(merchantKey(tx.note))) return 0;
  return categorizeMerchant(householdId, merchantKey(tx.note), tx.categoryId, tx.kind);
}
