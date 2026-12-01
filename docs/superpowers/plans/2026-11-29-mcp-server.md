# Serveur MCP de Foyra — plan d'exécution

Spec : `docs/superpowers/specs/2026-11-29-mcp-server-design.md`. Exécution native, TDD ; pas de commit sans accord de l'utilisateur.

1. Schéma `ApiToken` + migration `20261129010000_api_tokens`.
2. `src/lib/mcp/tokens.ts` : `createApiToken`, `listApiTokens`, `revokeApiToken`, `authenticateToken`. Test DB.
3. `src/lib/bank/import.ts` : `categorizeMerchant(householdId, key, categoryId)` ; `learnRule` l'utilise ; `isPersonalLabel` exportée.
4. `src/lib/mcp/tools.ts` : les sept outils (`callTool(ctx, name, args)`), `TOOLS` (définitions JSON Schema). Tests DB dont isolation entre foyers.
5. `src/lib/mcp/protocol.ts` : `handleMcp(req: Request): Promise<Response>` ; `src/app/api/mcp/route.ts` mince. Tests : 401, 405, Origin étranger 403, JSON invalide, notification 202, initialize, ping, tools/list.
6. Paramètres : actions `createApiTokenAction` / `revokeApiTokenAction`, section « Accès MCP » (admin), textes FR/AR.
7. `tsc`, suite complète, build, essai réel avec un client HTTP sur l'instance jetable.
