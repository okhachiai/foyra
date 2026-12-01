import { beforeEach, describe, expect, it } from "vitest";
import { setupHousehold } from "../auth";
import { prisma } from "../db";
import { handleMcp } from "./protocol";
import { createApiToken } from "./tokens";

let token: string;
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "ApiToken", "Session", "User", "Household" CASCADE`);
  const a = (await setupHousehold({ householdName: "T", name: "A", email: "a@test.fr", password: "password1" }))!;
  token = (await createApiToken(a.householdId, a.id, "Claude")).token;
});

const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }, method = "POST") =>
  handleMcp(new Request("http://foyra.test/api/mcp", { method, headers, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined }));
const rpc = (method: string, params?: unknown, id: number | undefined = 1) => ({ jsonrpc: "2.0", id, method, params });

describe("POST /api/mcp", () => {
  it("401 sans jeton valide, avec WWW-Authenticate", async () => {
    for (const headers of [{} as Record<string, string>, { authorization: "Bearer fyr_" + "x".repeat(43) }, { authorization: "Basic abc" }]) {
      const r = await post(rpc("ping"), headers);
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toBe("Bearer");
    }
  });
  it("405 hors POST, 403 si Origin étranger, 413 si corps trop gros", async () => {
    expect((await post(null, { authorization: `Bearer ${token}` }, "GET")).status).toBe(405);
    expect((await post(rpc("ping"), { authorization: `Bearer ${token}`, origin: "https://evil.test" })).status).toBe(403);
    expect((await post(rpc("ping"), { authorization: `Bearer ${token}`, origin: "http://foyra.test" })).status).toBe(200);
    expect((await post("x".repeat(100_001))).status).toBe(413);
  });
  it("JSON invalide → -32700 ; requête mal formée → -32600 ; notification → 202", async () => {
    expect((await (await post("{nope")).json()).error.code).toBe(-32700);
    expect((await (await post({ hello: 1 })).json()).error.code).toBe(-32600);
    const n = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(n.status).toBe(202);
    expect(await n.text()).toBe("");
  });
  it("initialize négocie la version et décrit le serveur", async () => {
    const r = (await (await post(rpc("initialize", { protocolVersion: "2025-03-26" }))).json()).result;
    expect(r).toMatchObject({ protocolVersion: "2025-03-26", serverInfo: { name: "foyra" }, capabilities: { tools: {} } });
    expect(r.instructions).toContain("list_categories");
    expect((await (await post(rpc("initialize", { protocolVersion: "1999" }))).json()).result.protocolVersion).toBe("2025-06-18");
  });
  it("ping, tools/list (7 outils), méthode inconnue, outil inconnu", async () => {
    expect((await (await post(rpc("ping"))).json()).result).toEqual({});
    const tools = (await (await post(rpc("tools/list"))).json()).result.tools;
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "categorize_merchant", "categorize_transactions", "create_category", "list_categories", "list_merchants_to_categorize", "list_transactions", "update_transaction",
    ]);
    expect((await (await post(rpc("nope"))).json()).error.code).toBe(-32601);
    expect((await (await post(rpc("tools/call", { name: "nope" }))).json()).error.code).toBe(-32602);
  });
  it("tools/call exécute l'outil au nom du créateur du jeton", async () => {
    const r = (await (await post(rpc("tools/call", { name: "create_category", arguments: { name: "Loisirs", kind: "EXPENSE" } }))).json()).result;
    expect(JSON.parse(r.content[0].text)).toMatchObject({ name: "Loisirs" });
    const err = (await (await post(rpc("tools/call", { name: "create_category", arguments: { name: "Loisirs", kind: "EXPENSE" } }))).json()).result;
    expect(err.isError).toBe(true);
  });
});
