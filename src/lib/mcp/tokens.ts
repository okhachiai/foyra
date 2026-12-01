import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { NotFoundError } from "../ledger";

/**
 * Jetons d'accès MCP. Format `fyr_` + 32 octets aléatoires (base64url) ; seule l'empreinte sha256 est gardée.
 * Un jeton agit au nom de son créateur et cesse de valoir s'il est révoqué ou si son créateur est désactivé.
 */
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const TOKEN_RE = /^fyr_[A-Za-z0-9_-]{43}$/;
const TOUCH_MS = 60_000;

export async function createApiToken(householdId: string, createdById: string, label: string) {
  const token = `fyr_${randomBytes(32).toString("base64url")}`;
  const row = await prisma.apiToken.create({ data: { householdId, createdById, label, prefix: token.slice(0, 8), tokenHash: sha256(token) } });
  return { id: row.id, token };
}

export const listApiTokens = (householdId: string) =>
  prisma.apiToken.findMany({
    where: { householdId },
    select: { id: true, label: true, prefix: true, createdAt: true, lastUsedAt: true, revokedAt: true },
    orderBy: { createdAt: "desc" },
  });

export async function revokeApiToken(householdId: string, id: string) {
  const { count } = await prisma.apiToken.updateMany({ where: { id, householdId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw new NotFoundError();
}

export type McpContext = { householdId: string; userId: string; timezone: string };

/** Contexte du jeton, ou null (inconnu, mal formé, révoqué, créateur désactivé). Dernier usage mis à jour au plus une fois par minute. */
export async function authenticateToken(token: string): Promise<McpContext | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await prisma.apiToken.findUnique({
    where: { tokenHash: sha256(token) },
    include: { createdBy: { select: { disabledAt: true } }, household: { select: { timezone: true } } },
  });
  if (!row || row.revokedAt || row.createdBy.disabledAt) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_MS) await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  return { householdId: row.householdId, userId: row.createdById, timezone: row.household.timezone };
}
