import { authenticateToken } from "./tokens";
import { callTool, TOOLS } from "./tools";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 100_000;
const INSTRUCTIONS =
  "Foyra household budget. Call list_categories first. Categorise bank operations with list_merchants_to_categorize then categorize_merchant (it also remembers the rule). " +
  "Search the web for a merchant's name only, never amounts or dates; if `personal` is true ask the user. Propose uncertain choices before applying them.";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });
const rpcError = (id: unknown, code: number, message: string) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** MCP « Streamable HTTP » sans état : un POST JSON-RPC, une réponse JSON. Le jeton Bearer dit qui agit et pour quel foyer. */
export async function handleMcp(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  // Un navigateur d'un autre site ne doit pas pouvoir appeler l'API ; les clients MCP n'envoient pas d'Origin.
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return json({ error: "Forbidden origin" }, 403);

  const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const ctx = bearer ? await authenticateToken(bearer) : null;
  if (!ctx) return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "Payload too large" }, 413);
  let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(raw);
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(null, -32600, "Invalid request");
  if (msg.id === undefined) return new Response(null, { status: 202 }); // notification : pas de réponse
  const { id, method } = msg;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};
  const ok = (result: unknown) => json({ jsonrpc: "2.0", id, result });

  switch (method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "foyra", version: "1.0.0" }, instructions: INSTRUCTIONS });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const result = typeof params.name === "string" ? await callTool(ctx, params.name, params.arguments) : null;
      return result ? ok(result) : rpcError(id, -32602, "Unknown tool");
    }
    default:
      return rpcError(id, -32601, "Method not found");
  }
}
