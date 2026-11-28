import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "./db";
import { complete, configuredProviders, LlmError, pickProvider, testConnection, sealSecret, encryptLegacyKeys, type LlmConfig } from "./llm";

const schema = { type: "object", properties: { a: { type: "string" } } };
const msgs = { system: "sys", user: "usr" };
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const NONE: LlmConfig = { llmProvider: null, claudeApiKey: null, claudeModel: null, geminiApiKey: null, geminiModel: null, localLlmUrl: null, localLlmModel: null, localLlmApiKey: null };
const cfg = (c: Partial<LlmConfig>): LlmConfig => ({ ...NONE, ...c });
const CLAUDE = cfg({ claudeApiKey: "k" });
const GEMINI = cfg({ geminiApiKey: "g" });
const LOCAL = cfg({ localLlmUrl: "http://llm", localLlmModel: "m" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("fournisseurs configurés", () => {
  it("aucun, Claude, puis les deux ; l'URL seule ne suffit pas", () => {
    expect(configuredProviders(NONE)).toEqual([]);
    expect(configuredProviders(CLAUDE)).toEqual(["CLAUDE"]);
    expect(configuredProviders({ ...CLAUDE, localLlmUrl: "http://x" })).toEqual(["CLAUDE"]);
    expect(configuredProviders({ ...LOCAL, claudeApiKey: "k" })).toEqual(["CLAUDE", "LOCAL"]);
  });

  it("pickProvider replie sur Claude, sinon null", () => {
    expect(pickProvider(cfg({ llmProvider: "LOCAL" }))).toBeNull();
    expect(pickProvider({ ...CLAUDE, llmProvider: "LOCAL" })).toBe("CLAUDE");
    expect(pickProvider(CLAUDE)).toBe("CLAUDE");
  });

  it("pickProvider : seul le local configuré, sans préférence ⇒ LOCAL", () => {
    expect(pickProvider(LOCAL)).toBe("LOCAL");
    expect(pickProvider({ ...LOCAL, llmProvider: "CLAUDE" })).toBe("LOCAL");
    expect(pickProvider({ ...LOCAL, claudeApiKey: "k", llmProvider: "LOCAL" })).toBe("LOCAL");
  });
});

describe("complete", () => {
  it("Claude : outil rapport forcé, renvoie l'entrée du tool_use", async () => {
    const f = vi.fn().mockResolvedValue(ok({ content: [{ type: "text", text: "x" }, { type: "tool_use", input: { a: "b" } }] }));
    vi.stubGlobal("fetch", f);
    const r = await complete("CLAUDE", CLAUDE, msgs, schema);
    expect(r).toEqual({ model: "claude-sonnet-5-5", text: '{"a":"b"}' });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers["x-api-key"]).toBe("k");
    expect(init.headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.system).toBe("sys");
    expect(body.tools[0]).toMatchObject({ name: "rapport", input_schema: schema });
    expect(body.tool_choice).toEqual({ type: "tool", name: "rapport" });
    expect(body.messages).toEqual([{ role: "user", content: "usr" }]);
  });

  it("Gemini : clé en en-tête, schéma JSON, tour « model » au retry, parties thought ignorées", async () => {
    const f = vi.fn().mockResolvedValue(ok({ candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "hmm" }, { text: '{"a":' }, { text: '"b"}' }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5 } }));
    vi.stubGlobal("fetch", f);
    const r = await complete("GEMINI", GEMINI, { ...msgs, retry: { previous: "{}", error: "bad" } }, schema);
    expect(r).toEqual({ model: "gemini-2.5-flash", text: '{"a":"b"}', inputTokens: 3, outputTokens: 5 });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    expect(init.headers["x-goog-api-key"]).toBe("g");
    const body = JSON.parse(init.body);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "sys" }] });
    expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseJsonSchema: schema });
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(["user", "model", "user"]);
    expect(configuredProviders(GEMINI)).toEqual(["GEMINI"]);
  });

  it("Gemini : MAX_TOKENS et réponse vide en LlmError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{" }] } }] })));
    await expect(complete("GEMINI", GEMINI, msgs, schema)).rejects.toThrow("truncated");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ candidates: [] })));
    await expect(complete("GEMINI", GEMINI, msgs, schema)).rejects.toThrow("empty response");
  });

  it("Claude : retry ajoute la réponse refusée et la demande de correction", async () => {
    const f = vi.fn().mockResolvedValue(ok({ content: [{ type: "tool_use", input: {} }] }));
    vi.stubGlobal("fetch", f);
    const r = await complete("CLAUDE", { ...CLAUDE, claudeModel: "autre" }, { ...msgs, retry: { previous: "{}", error: "bad" } }, schema);
    expect(r.model).toBe("autre");
    expect(JSON.parse(f.mock.calls[0][1].body).messages).toEqual([
      { role: "user", content: "usr" },
      { role: "assistant", content: "{}" },
      { role: "user", content: "Response rejected: bad. Fix it and send the complete JSON again." },
    ]);
  });

  it("local : URL sans slash final, json_schema, Bearer seulement avec clé", async () => {
    const local = cfg({ localLlmUrl: "http://llm:8080/", localLlmModel: "m" });
    const f = vi.fn().mockResolvedValue(ok({ choices: [{ message: { content: "{}" } }] }));
    vi.stubGlobal("fetch", f);
    expect(await complete("LOCAL", local, msgs, schema)).toEqual({ model: "m", text: "{}" });
    let [url, init] = f.mock.calls[0];
    expect(url).toBe("http://llm:8080/v1/chat/completions");
    expect(init.headers.Authorization).toBeUndefined();
    const body = JSON.parse(init.body);
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: { name: "rapport", schema } });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("sys");
    expect(body.messages[0].content).toContain('"properties"');
    expect(body.messages[1]).toEqual({ role: "user", content: "usr" });

    await complete("LOCAL", { ...local, localLlmApiKey: "sk" }, { ...msgs, retry: { previous: "p", error: "e" } }, schema);
    [, init] = f.mock.calls[1];
    expect(init.headers.Authorization).toBe("Bearer sk");
    expect(JSON.parse(init.body).messages.slice(2)).toEqual([
      { role: "assistant", content: "p" },
      { role: "user", content: "Response rejected: e. Fix it and send the complete JSON again." },
    ]);
  });

  it("HTTP non 2xx et réseau en LlmError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }));
    await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toThrow(new LlmError("LLM provider: too many requests or quota reached (429), try again later"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
    await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toThrow("LLM provider unreachable");
    await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toBeInstanceOf(LlmError);
  });

  it("erreurs explicites : statut, détail du fournisseur, cause réseau, délai", async () => {
    const http = (status: number, body: unknown) => vi.fn().mockResolvedValue({ ok: false, status, json: async () => body });
    vi.stubGlobal("fetch", http(401, { error: { message: "invalid x-api-key" } }));
    await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toThrow("LLM provider: invalid or missing API key (401) — invalid x-api-key");
    vi.stubGlobal("fetch", http(404, { error: "model 'm' not found" }));
    await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow("not found (404): check the model name and the URL (without /v1) — model 'm' not found");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })));
    await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow("connection refused on llm");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" })));
    await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow("timed out");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } }));
    await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow("unreadable response");
  });

  it("testConnection : valide une vraie réponse structurée pour les deux fournisseurs", async () => {
    const f = vi.fn().mockResolvedValueOnce(ok({ content: [{ type: "tool_use", input: { ok: true } }] })).mockResolvedValueOnce(ok({ choices: [{ message: { content: '{"ok":true}' } }] }));
    vi.stubGlobal("fetch", f);
    expect(await testConnection("CLAUDE", CLAUDE)).toBe("claude-sonnet-5-5");
    expect(JSON.parse(f.mock.calls[0][1].body).max_tokens).toBe(256);
    expect(await testConnection("LOCAL", LOCAL)).toBe("m");
    expect(f.mock.calls[1][0]).toBe("http://llm/v1/chat/completions");
  });

  it("réponse tronquée : LlmError pour les deux fournisseurs", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ stop_reason: "max_tokens", content: [{ type: "tool_use", input: {} }] })));
    await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toThrow(new LlmError("LLM provider: truncated response."));
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).max_tokens).toBe(8192);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ choices: [{ finish_reason: "length", message: { content: "{" } }] })));
    await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow(new LlmError("LLM provider: truncated response."));
  });

  it("200 sans content tableau ni choices : réponse vide, jamais TypeError", async () => {
    for (const body of [{ content: "texte" }, { content: { type: "tool_use" } }, {}, null]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok(body)));
      await expect(complete("CLAUDE", CLAUDE, msgs, schema)).rejects.toThrow(new LlmError("LLM provider: empty response"));
    }
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ choices: [{ message: { content: "", reasoning_content: '{"a":1}' } }] })));
    expect((await complete("LOCAL", LOCAL, msgs, schema)).text).toBe('{"a":1}');
    for (const body of [{}, { choices: "x" }, { choices: [] }, { choices: [{ message: { content: "" } }] }, null]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok(body)));
      await expect(complete("LOCAL", LOCAL, msgs, schema)).rejects.toThrow(new LlmError("LLM provider: empty response"));
    }
  });
});

describe("secret storage and connection capability", () => {
  it("refuses new plaintext storage without an encryption secret", () => {
    vi.stubEnv("LLM_KEY_SECRET", "");
    expect(() => sealSecret("sensitive-api-key")).toThrow("storage is disabled");
  });
  it("does not mistake a successful HTTP response for structured-output support", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ choices: [{ message: { content: "hello" } }] })));
    await expect(testConnection("LOCAL", LOCAL)).rejects.toThrow("required structured response");
  });
  it("encrypts legacy keys without changing already encrypted keys", async () => {
    vi.stubEnv("LLM_KEY_SECRET", "test-encryption-secret");
    const h = await prisma.household.create({ data: { name: "Encryption migration", claudeApiKey: "old-plaintext-key" } });
    try {
      await encryptLegacyKeys();
      const first = await prisma.household.findUniqueOrThrow({ where: { id: h.id } });
      expect(first.claudeApiKey).toMatch(/^enc:v1:/);
      await encryptLegacyKeys();
      expect((await prisma.household.findUniqueOrThrow({ where: { id: h.id } })).claudeApiKey).toBe(first.claudeApiKey);
    } finally { await prisma.household.delete({ where: { id: h.id } }); }
  });
});
