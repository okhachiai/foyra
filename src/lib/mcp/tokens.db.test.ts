import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { prisma } from "../db";
import { authenticateToken, createApiToken, listApiTokens, revokeApiToken } from "./tokens";

let hh: string, user: string;
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "ApiToken", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "A", email: "a@test.fr", password: "password1" }))!;
  hh = a.householdId;
  user = a.id;
});

describe("jetons MCP", () => {
  it("le jeton créé s'authentifie ; seule son empreinte est stockée", async () => {
    const { token } = await createApiToken(hh, user, "Claude");
    expect(token).toMatch(/^fyr_[\w-]{43}$/);
    const row = await prisma.apiToken.findFirstOrThrow();
    expect(row.tokenHash).not.toContain(token);
    expect(row.prefix).toBe(token.slice(0, 8));
    expect(await authenticateToken(token)).toMatchObject({ householdId: hh, userId: user, timezone: expect.any(String) });
  });
  it("refuse un jeton inconnu, mal formé, révoqué ou dont le créateur est désactivé", async () => {
    const { token, id } = await createApiToken(hh, user, "Claude");
    expect(await authenticateToken("fyr_" + "x".repeat(43))).toBeNull();
    expect(await authenticateToken("nope")).toBeNull();
    expect(await authenticateToken("fyr_" + "x".repeat(500))).toBeNull();
    await prisma.user.update({ where: { id: user }, data: { disabledAt: new Date() } });
    expect(await authenticateToken(token)).toBeNull();
    await prisma.user.update({ where: { id: user }, data: { disabledAt: null } });
    expect(await authenticateToken(token)).not.toBeNull();
    await revokeApiToken(hh, id);
    expect(await authenticateToken(token)).toBeNull();
  });
  it("marque le dernier usage et liste les jetons du foyer sans leur secret", async () => {
    const { token } = await createApiToken(hh, user, "Claude");
    await authenticateToken(token);
    const [t] = await listApiTokens(hh);
    expect(t).toMatchObject({ label: "Claude", revokedAt: null });
    expect(t.lastUsedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(t)).not.toContain(token);
  });
  it("on ne révoque que les jetons de son foyer", async () => {
    const { id } = await createApiToken(hh, user, "Claude");
    await expect(revokeApiToken("autre-foyer", id)).rejects.toThrow();
    expect((await listApiTokens(hh))[0].revokedAt).toBeNull();
  });
});
