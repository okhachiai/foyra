"use server";

import { randomUUID, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { BudgetSource, CategoryKind, LlmProvider, Role } from "@prisma/client";
import {
  changePassword, checkCredentials, clearLoginFailures, createMember, endSession, householdExists, loginBlocked, MAX_PASSWORD,
  recordLoginFailure, requireAdmin, requireUser, setDisabled, setRole, setupHousehold, setupToken, startSession, updateDisplayName, updateHousehold,
} from "@/lib/auth";
import { monthPeriod } from "@/lib/period";
import { createEntry, deleteTransaction, LedgerError, NotFoundError, parseDay, todayIn, updateEntry, type EntryInput } from "@/lib/ledger";
import { addDefaultCategories, createCategory, deleteCategory, parseForecast, setCategoryArchived, updateCategory, type CategoryFields } from "@/lib/categories";
import { addItem, createBudget, deleteBudget, formatMonth, type IncomeLine, itemSignature, moveItem, parseMonth, removeItem, saveItems, setBudgetPeriod, setBudgetStatus, validateBudget, type ItemFields } from "@/lib/budget";
import { createCharge, deleteCharge, payCharge, updateCharge, type ChargeInput } from "@/lib/charges";
import { createLoan, deleteLoan, prepay, updateLoan, type LoanInput } from "@/lib/loans";
import { configuredProviders, listModels, LlmError, openSecret, PROVIDER_LABELS, sealSecret, secretStorageReady, testConnection, type LlmConfig } from "@/lib/llm";
import { prisma } from "@/lib/db";
import { parseCents } from "@/lib/money";
import { applyPlan, exportBudgetPrompt, requestReport, retryReport, undoPlan } from "@/lib/report";
import { importBudget, parseBudgetFile } from "@/lib/budget-file";
import { addSaving } from "@/lib/savings";
import { importFiles, learnRule } from "@/lib/bank/import";
import { MAX_FILE_BYTES } from "@/lib/bank/read";
import { syncSalaryBudgets } from "@/lib/bank/salary";
import { updateBankAccount } from "@/lib/bank/accounts";
import { RESET_PARTS, resetParts, type ResetPart } from "@/lib/reset";
import { createApiToken, revokeApiToken } from "@/lib/mcp/tokens";
import { OfxFormatError } from "@/lib/bank/ofx";
import type { FormState } from "./form";
import { itemFlags, sharedField, str } from "./form-fields";
import { LOCALE_COOKIE, toLocale } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n-server";
import { FLASH_COOKIE, type ToastType } from "@/lib/flash";
import type { Vars } from "@/lib/i18n";

// Messages are English source text; ActionForm translates them for display (see i18n.ts).
const AMOUNT_ERROR = "Invalid amount: a number above 0, at most 2 decimals (e.g. 12.50).";

/** Validation errors, field → first message. */
type Errors = Record<string, string>;
const failed = (errors: Errors) => Object.keys(errors).length > 0;

/** Runs a business write; returns the form error state, or null on success. */
async function run(fn: () => Promise<unknown>): Promise<FormState | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    // `error` always set: shown at the top when no <Field> of the form carries that field (see globals.css).
    if (e instanceof LedgerError) return { error: e.message, fields: e.field ? { [e.field]: e.message } : undefined };
    if (e instanceof NotFoundError) return { error: "Item not found." };
    throw e;
  }
}

function amountField(fd: FormData, errors: Errors) {
  const amount = parseCents(str(fd, "amount"));
  if (amount === null) errors.amount ??= AMOUNT_ERROR;
  return amount ?? 0;
}

function dayField(fd: FormData, errors: Errors) {
  const day = parseDay(str(fd, "occurredOn"));
  if (!day) errors.occurredOn ??= "Invalid date.";
  return day ?? new Date(0);
}

const noteField = (fd: FormData) => str(fd, "note").slice(0, 500) || null;

async function passwordField(fd: FormData, errors: Errors) {
  const password = String(fd.get("password") ?? "");
  if (password.length < 8) errors.password ??= "8 characters minimum.";
  if (password.length > MAX_PASSWORD) errors.password ??= (await getI18n()).t("{n} characters maximum.", { n: MAX_PASSWORD });
  return password;
}

function emailField(fd: FormData, errors: Errors) {
  const email = str(fd, "email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) errors.email ??= "Invalid email address.";
  return email;
}

function requiredField(fd: FormData, name: string, errors: Errors) {
  const value = str(fd, name).slice(0, 100);
  if (!value) errors[name] ??= "Required field.";
  return value;
}

/**
 * Success exit: leaves a one-shot toast message (cookie read by the root layout, see ToastProvider), then redirects.
 * Always `return done(…)` / `?? done(…)`: it is async because cookies() is.
 */
async function done(path: string, text?: string, opts: { vars?: Vars; type?: ToastType } = {}): Promise<never> {
  if (text) (await cookies()).set(FLASH_COOKIE, JSON.stringify({ type: opts.type ?? "success", text, vars: opts.vars, n: randomUUID().slice(0, 8) }), { path: "/", maxAge: 60, sameSite: "lax", httpOnly: false });
  revalidatePath("/", "layout");
  redirect(path);
}

// --- Setup, sign-in, sign-out ---

/** Setup token (SETUP_TOKEN, or the one in the server logs): always required by /setup. */
function setupTokenOk(given: string) {
  const a = Buffer.from(given), b = Buffer.from(setupToken());
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function setupAction(_: FormState, fd: FormData): Promise<FormState> {
  if (await householdExists()) redirect("/login");
  if (!setupTokenOk(String(fd.get("setupToken") ?? ""))) return { fields: { setupToken: "Incorrect setup token." } };
  const errors: Errors = {};
  const input = {
    householdName: requiredField(fd, "householdName", errors),
    name: requiredField(fd, "name", errors),
    email: emailField(fd, errors),
    password: await passwordField(fd, errors),
  };
  if (failed(errors)) return { fields: errors };
  const admin = await setupHousehold(input);
  if (!admin) redirect("/login"); // another setup won the race
  await startSession(admin.id);
  return done("/dashboard", "Household created. Welcome to Foyra!");
}

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const h = await headers();
  // Behind the reverse proxy (APP_URL set): right-most entry, added by the proxy.
  // Without a proxy these headers are client-chosen: rate limiting by email only.
  const ip = process.env.APP_URL ? h.get("x-forwarded-for")?.split(",").at(-1)?.trim() || h.get("x-real-ip")?.trim() || "" : "";
  const email = str(fd, "email").toLowerCase();
  const neutral = { error: "Unable to sign in. Check your credentials or try again later." };
  if (loginBlocked(ip, email)) return neutral;
  const user = await checkCredentials(email, String(fd.get("password") ?? ""));
  if (!user) {
    recordLoginFailure(ip, email);
    return neutral;
  }
  clearLoginFailures(ip, email);
  await startSession(user.id);
  return done("/dashboard", "Signed in. Welcome back!");
}

export async function logoutAction() {
  await endSession();
  (await cookies()).set(FLASH_COOKIE, JSON.stringify({ type: "info", text: "You have been signed out.", n: randomUUID().slice(0, 8) }), { path: "/", maxAge: 60, sameSite: "lax", httpOnly: false });
  redirect("/login");
}

// --- Language ---

/** Interface language, kept for a year in a cookie (per browser); unknown values fall back to English. */
export async function setLocaleAction(fd: FormData) {
  (await cookies()).set(LOCALE_COOKIE, toLocale(str(fd, "locale")), { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: true });
  revalidatePath("/", "layout");
}

// --- Members ---

export async function createMemberAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const role: Role = str(fd, "role") === "ADMIN" ? "ADMIN" : "MEMBER";
  const input = { name: requiredField(fd, "name", errors), email: emailField(fd, errors), password: await passwordField(fd, errors), role };
  if (failed(errors)) return { fields: errors };
  if (!(await createMember(admin.householdId, input))) return { fields: { email: "This address is already in use." } };
  return done("/members", "Member {name} added.", { vars: { name: input.name } });
}

export async function setRoleAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const id = str(fd, "id");
  const role: Role = str(fd, "role") === "ADMIN" ? "ADMIN" : "MEMBER";
  return (await run(() => setRole(admin.householdId, admin.id, id, role))) ?? done(`/members/${encodeURIComponent(id)}`, role === "ADMIN" ? "Member is now an administrator." : "Member is now a regular member.");
}

export async function setDisabledAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const id = str(fd, "id");
  const disable = str(fd, "disabled") === "1";
  return (await run(() => setDisabled(admin.householdId, admin.id, id, disable)))
    ?? (disable ? done(`/members/${encodeURIComponent(id)}`, "Account disabled. This member can no longer sign in.", { type: "warning" }) : done(`/members/${encodeURIComponent(id)}`, "Account re-enabled."));
}

export async function updateBankAccountAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const label = requiredField(fd, "label", errors).slice(0, 100);
  if (failed(errors)) return { fields: errors };
  const owner = str(fd, "ownerId");
  return (await run(() => updateBankAccount(admin.householdId, str(fd, "id"), { label, ownerId: owner === "joint" ? null : owner })))
    ?? done("/members", "Account {name} updated.", { vars: { name: label } });
}

/** Remise à zéro des parties cochées : administrateur ; la confirmation est la modale du formulaire. */
export async function resetDataAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const parts = RESET_PARTS.filter((p): p is ResetPart => fd.getAll("part").includes(p));
  if (!parts.length) return { error: "Select at least one item to delete." };
  const count = Object.values(await resetParts(admin.householdId, parts)).reduce((n, c) => n + c, 0);
  return done("/settings", "{count} items deleted.", { vars: { count }, type: "warning" });
}

// --- Preferences ---

/** Chosen provider: empty → null (first configured); only configured providers are accepted. */
function providerField(fd: FormData, name: string, config: LlmConfig, errors: Errors): LlmProvider | null {
  const raw = str(fd, name);
  if (!raw) return null;
  const provider = configuredProviders(config).find((p) => p === raw);
  if (!provider) errors[name] ??= "Provider not configured.";
  return provider ?? null;
}

export async function updateProfileAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  const name = requiredField(fd, "name", errors);
  if (failed(errors)) return { fields: errors };
  await updateDisplayName(user.id, name);
  return done("/settings", "Your name has been updated.");
}

export async function updateHouseholdAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const name = requiredField(fd, "householdName", errors);
  const budgetSource = str(fd, "budgetSource") as BudgetSource;
  if (budgetSource !== "PREVIOUS" && budgetSource !== "TEMPLATES") errors.budgetSource ??= "Invalid choice.";
  if (failed(errors)) return { fields: errors };
  await updateHousehold(admin.householdId, { name, budgetSource });
  return done("/settings", "Household settings saved.");
}

/** Secret key: empty = unchanged (never shown again), `clear_<name>` checked = erased. Encrypted on save (an old plaintext key gets encrypted along the way). */
function secretField(fd: FormData, name: string, current: string | null) {
  if (fd.get(`clear_${name}`)) return null;
  const value = str(fd, name).slice(0, 500);
  if (str(fd, "intent") === "test") return value || current;
  if (!value && !secretStorageReady()) return current;
  return (value || current) && sealSecret(value || current!);
}

/** Household LLM settings; the preferred provider is validated against the submitted settings. */
export async function updateLlmAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const h = admin.household;
  const localLlmUrl = str(fd, "localLlmUrl").slice(0, 500).replace(/\/+$/, "") || null;
  if (localLlmUrl && !/^https?:\/\/[^\s/]/.test(localLlmUrl)) errors.localLlmUrl ??= "http(s) URL expected, e.g. http://localhost:11434";
  if (!secretStorageReady() && (str(fd, "claudeApiKey") || str(fd, "geminiApiKey") || str(fd, "localLlmApiKey")) && str(fd, "intent") !== "test") return { error: "API key storage is disabled until the operator configures LLM_KEY_SECRET." };
  const config: LlmConfig & { aiLocale: string; aiAutomatic: boolean; aiMinimizeData: boolean } = {
    aiLocale: toLocale(str(fd, "aiLocale")),
    aiAutomatic: fd.get("aiAutomatic") === "on",
    aiMinimizeData: fd.get("aiMinimizeData") === "on",
    llmProvider: null,
    claudeApiKey: secretField(fd, "claudeApiKey", h.claudeApiKey),
    claudeModel: str(fd, "claudeModel").slice(0, 100) || null,
    geminiApiKey: secretField(fd, "geminiApiKey", h.geminiApiKey),
    geminiModel: str(fd, "geminiModel").slice(0, 100) || null,
    localLlmUrl,
    localLlmModel: str(fd, "localLlmModel").slice(0, 100) || null,
    localLlmApiKey: secretField(fd, "localLlmApiKey", h.localLlmApiKey),
  };
  config.llmProvider = providerField(fd, "llmProvider", config, errors);
  if (failed(errors)) return { fields: errors };
  if (str(fd, "intent") === "test") return testLlm(config);
  if (config.aiAutomatic && (!process.env.CRON_TOKEN || !configuredProviders(config).length)) return { error: "Configure a provider and the report worker before enabling automatic reports." };
  await updateHousehold(admin.householdId, config);
  return done("/settings/ai", "AI settings saved.");
}

/** Models available to the typed key (or the saved one when the field is empty). */
export async function listModelsAction(provider: "CLAUDE" | "GEMINI", typedKey: string): Promise<{ models?: string[]; error?: string }> {
  const admin = await requireAdmin();
  const key = typedKey.trim().slice(0, 500) || openSecret(provider === "CLAUDE" ? admin.household.claudeApiKey : admin.household.geminiApiKey);
  if (!key) return { error: "Enter an API key to list the models." };
  try {
    return { models: await listModels(provider, key) };
  } catch (e) {
    if (!(e instanceof LlmError)) throw e;
    return { error: e.message };
  }
}

/** Tests each filled-in provider with the form values (not saved). */
async function testLlm(config: LlmConfig): Promise<FormState> {
  // Fournisseur préféré choisi : on ne teste que lui.
  const providers = config.llmProvider ? [config.llmProvider] : configuredProviders(config);
  if (!providers.length) return { error: "No provider to test: enter the Claude or Gemini key, or the local URL and model." };
  const { t } = await getI18n();
  const ok: string[] = [], ko: string[] = [];
  for (const p of providers) {
    try {
      ok.push(t("{provider}: connection succeeded (model {model}).", { provider: t(PROVIDER_LABELS[p]), model: await testConnection(p, config) }));
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      ko.push(`${t(PROVIDER_LABELS[p])}: ${e.message}`);
    }
  }
  return { error: ko.join("\n") || undefined, notice: ok.join("\n") || undefined };
}

// --- My account ---

export async function changePasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  const current = String(fd.get("current") ?? "");
  if (!current) errors.current ??= "Required field.";
  const password = await passwordField(fd, errors);
  if (String(fd.get("confirm") ?? "") !== password) errors.confirm ??= "The confirmation does not match.";
  if (failed(errors)) return { fields: errors };
  return (await run(() => changePassword(user.id, current, password))) ?? done("/profile", "Password changed. Your other sessions have been closed.");
}

// --- Income, expenses ---

function entryFields(fd: FormData, errors: Errors): EntryInput {
  const kind = str(fd, "kind");
  if (kind !== "INCOME" && kind !== "EXPENSE") errors.kind ??= "Choose expense or income.";
  const paidById = str(fd, "paidById");
  if (!paidById) errors.paidById ??= "Required field.";
  return {
    kind: kind as EntryInput["kind"], amount: amountField(fd, errors), occurredOn: dayField(fd, errors),
    note: noteField(fd), categoryId: str(fd, "categoryId") || null, paidById, shared: sharedField(fd),
  };
}

/** Key generated by the form (one per render): replaying the submission creates no duplicate. */
const idempotencyKey = (fd: FormData) => str(fd, "idempotencyKey").slice(0, 100) || null;

export async function createEntryAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  const input = entryFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  // Allow-list: only the fixed values "dashboard" and "budget" change the return page.
  const back = str(fd, "back");
  const failure = await run(() => createEntry(user.householdId, user.id, { ...input, idempotencyKey: idempotencyKey(fd) }));
  if (failure) return failure;
  const added = input.kind === "INCOME" ? "Income added." : "Expense added.";
  if (back === "dashboard") return done("/dashboard", added);
  // Back to the budget whose period contains the transaction's date.
  const budget = back === "budget" ? await prisma.budget.findFirst({ where: { householdId: user.householdId, startsOn: { lte: input.occurredOn }, endsOn: { gte: input.occurredOn } }, select: { id: true } }) : null;
  return done(back === "budget" ? (budget ? `/budget?b=${encodeURIComponent(budget.id)}` : "/budget") : `/transactions?m=${formatMonth(input.occurredOn)}`, added);
}

export async function updateTransactionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId, household } = await requireUser();
  const errors: Errors = {};
  const input = entryFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  const id = str(fd, "id");
  const failure = await run(async () => {
    await updateEntry(householdId, id, input);
    if (input.categoryId) await learnRule(householdId, id); // opération importée : retient le marchand
    if (input.categoryId && input.kind === "INCOME") await syncSalaryBudgets(householdId, parseDay(todayIn(household.timezone))!); // un salaire classé à la main ouvre son budget
  });
  return failure ?? done(`/transactions?m=${formatMonth(input.occurredOn)}`, "Transaction updated.");
}

/**
 * Import of bank statements (OFX, Revolut CSV; several files, all accounts): new operations only, categorised by the rules,
 * internal transfers skipped. A new account first asks its owner (nothing is imported), then salaries open draft budgets.
 */
export async function importBankAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const picked = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!picked.length) return { error: "Choose a bank statement." };
  if (picked.some((f) => f.size > MAX_FILE_BYTES)) return { error: "File too large (5 MB maximum)." };
  const owners = Object.fromEntries([...fd.entries()].flatMap(([k, v]) => (k.startsWith("owner:") && typeof v === "string" ? [[k.slice(6), v]] : [])));
  let out: Awaited<ReturnType<typeof importFiles>>;
  try {
    const files = await Promise.all(picked.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    out = await importFiles(user.householdId, user.id, files, owners);
  } catch (e) {
    if (e instanceof OfxFormatError || e instanceof LedgerError) return { error: e.message };
    throw e;
  }
  if ("needOwners" in out) return { accounts: out.needOwners, notice: "Say who owns each account, then import again." };
  const res = out.result;
  const sync = await syncSalaryBudgets(user.householdId, parseDay(todayIn(user.household.timezone))!);
  const vars = { added: res.added, duplicates: res.duplicates, transfers: res.transfers, open: res.added - res.categorized, created: sync.created, completed: sync.completed, skipped: sync.skipped.length };
  return done("/transactions", sync.skipped.length
    ? "{added} imported, {duplicates} already known, {transfers} internal transfers skipped, {open} to categorise. Budgets: {created} created, {completed} completed, {skipped} left untouched (validated, entered by hand or overlapping)."
    : "{added} imported, {duplicates} already known, {transfers} internal transfers skipped, {open} to categorise. Budgets: {created} created, {completed} completed.", { vars });
}

export async function deleteTransactionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  return (await run(() => deleteTransaction(householdId, str(fd, "id")))) ?? done("/transactions", "Transaction deleted.");
}

/** Savings deposit: an expense in the savings category (deducted from income), shared unless unchecked. */
export async function addSavingAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  const amount = amountField(fd, errors), occurredOn = dayField(fd, errors);
  const paidById = str(fd, "paidById");
  if (!paidById) errors.paidById ??= "Required field.";
  if (failed(errors)) return { fields: errors };
  return (await run(() => addSaving(user.householdId, user.id, { amount, occurredOn, paidById, note: noteField(fd), shared: sharedField(fd), idempotencyKey: idempotencyKey(fd) }))) ?? done(`/savings?m=${formatMonth(occurredOn)}`, "Savings deposit recorded.");
}

// --- Categories (catalogue reserved to admins) ---

function categoryFields(fd: FormData, errors: Errors): CategoryFields {
  const sortOrder = Number(str(fd, "sortOrder") || "0");
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100_000) errors.sortOrder ??= "Invalid order: whole number.";
  return {
    name: requiredField(fd, "name", errors), sortOrder,
    enabled: fd.get("enabled") === "on", recurring: fd.get("recurring") === "on", isTemplate: fd.get("isTemplate") === "on",
    fixed: fd.has("fixed") ? fd.get("fixed") === "1" : undefined, // field shown only for a top-level expense
  };
}

export async function createCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const kind = str(fd, "kind");
  if (kind !== "INCOME" && kind !== "EXPENSE") errors.kind ??= "Choose expense or income.";
  const input = { ...categoryFields(fd, errors), kind: kind as CategoryKind, parentId: str(fd, "parentId") || null };
  if (failed(errors)) return { fields: errors };
  return (await run(() => createCategory(admin.householdId, input))) ?? done("/categories", "Category created.");
}

export async function updateCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const input = categoryFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  return (await run(() => updateCategory(admin.householdId, str(fd, "id"), input))) ?? done("/categories", "Category updated.");
}

export async function archiveCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const restore = str(fd, "restore") === "1";
  return (await run(() => setCategoryArchived(admin.householdId, str(fd, "id"), !restore))) ?? done("/categories", restore ? "Category restored." : "Category archived.");
}

export async function deleteCategoryAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  return (await run(() => deleteCategory(admin.householdId, str(fd, "id")))) ?? done("/categories", "Category deleted.");
}

export async function addDefaultCategoriesAction(): Promise<FormState> {
  const admin = await requireAdmin();
  await addDefaultCategories(admin.householdId);
  return done("/categories", "Default categories added.");
}

// --- Budgets: a period with an opening and a closing date (no transaction is changed here) ---

const BUDGET_AMOUNT = "Invalid amount: 0 or more, at most 2 decimals (e.g. 150 or 12.50).";

/** Opening and closing dates of a budget form (`startsOn`, `endsOn`, YYYY-MM-DD, both required, closing not before opening). */
function periodFields(fd: FormData, errors: Errors) {
  const start = parseDay(str(fd, "startsOn")), end = parseDay(str(fd, "endsOn"));
  if (!start) errors.startsOn ??= "Invalid date.";
  if (!end) errors.endsOn ??= "Invalid date.";
  if (start && end && end < start) errors.endsOn ??= "The closing date must not be before the opening date.";
  return { start: start ?? new Date(0), end: end ?? new Date(0) };
}

export async function createBudgetAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  // One date at creation: the closing date is set when the budget is validated (provisionally the end of the opening month).
  const start = parseDay(str(fd, "startsOn"));
  if (!start) return { fields: { startsOn: "Invalid date." } };
  const period = { start, end: monthPeriod(start).end }; // ouverture = date saisie (pas le 1er du mois)
  // Income entered at creation: rows `inc:label` / `inc:amount` / `inc:cat`; a row with neither label nor amount is ignored.
  const labels = fd.getAll("inc:label"), amounts = fd.getAll("inc:amount"), cats = fd.getAll("inc:cat");
  const incomes: IncomeLine[] = [];
  for (const [k, l] of labels.entries()) {
    const label = String(l).trim().slice(0, 100), raw = String(amounts[k] ?? "").trim();
    if (!label && !raw) continue;
    if (!label) return { error: "Label required for each income." };
    const amount = parseForecast(raw);
    if (amount === undefined) return { error: `${label}: ${(await getI18n()).t(BUDGET_AMOUNT)}` };
    incomes.push({ label, amount, categoryId: String(cats[k] ?? "") || null });
  }
  let id = "";
  return (await run(async () => (id = (await createBudget(user.householdId, period, labels.length ? incomes : undefined)).id))) ?? done(`/budget?b=${encodeURIComponent(id)}`, "Budget created.");
}

/** Changes the opening and closing dates of a budget. */
export async function updateBudgetPeriodAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const id = str(fd, "budgetId");
  const start = parseDay(str(fd, "startsOn")), end = parseDay(str(fd, "endsOn"));
  if (!start || !end) return { fields: { startsOn: "Invalid date." } };
  const period = { start, end: end < start ? start : end }; // closing date not edited here: set at validation
  return (await run(() => setBudgetPeriod(user.householdId, id, period))) ?? done(`/budget?b=${encodeURIComponent(id)}`, "Budget dates updated.");
}

/** Deletes a budget and its lines; transactions are kept (they belong to a period by date only). */
export async function deleteBudgetAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return (await run(() => deleteBudget(user.householdId, str(fd, "budgetId")))) ?? done("/budget", "Budget deleted.");
}

/** Fields of a row `<prefix>label`, `<prefix>amount`…; empty amount = 0. */
function itemFields(fd: FormData, prefix: string, errors: Errors): ItemFields {
  const label = str(fd, `${prefix}label`).slice(0, 100);
  if (!label) errors[`${prefix}label`] ??= "Label required.";
  const amount = parseForecast(str(fd, `${prefix}amount`));
  if (amount === undefined) errors[`${prefix}amount`] ??= BUDGET_AMOUNT;
  return {
    label, amount: amount ?? 0, included: fd.get(`${prefix}included`) === "on", recurring: fd.get(`${prefix}recurring`) === "on", ...itemFlags(fd, prefix),
  };
}

/**
 * Single budget form: saves changed rows (unchanged `sig:<id>` signature = row skipped,
 * so another member's input is not overwritten), then applies the button used:
 * `op=save`, `op=remove:<id>`, `op=move:<up|down>:<id>`, `op=add:<INCOME|EXPENSE|parentId>`, `op=status:<DRAFT|VALIDATED>`.
 */
export async function budgetAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const budgetId = str(fd, "budgetId");
  const op = str(fd, "op");
  const errors: Errors = {};

  const changed = new Map<string, ItemFields>();
  for (const id of fd.getAll("item").map(String)) {
    const f = itemFields(fd, `${id}:`, errors);
    if (itemSignature(f) !== str(fd, `sig:${id}`)) changed.set(id, f);
  }
  let added: (ItemFields & { kind: CategoryKind; parentId: string | null }) | null = null;
  if (op.startsWith("add:")) {
    const target = op.slice(4);
    const kind = target === "INCOME" || target === "EXPENSE" ? target : "EXPENSE";
    const fields = itemFields(fd, `new:${target}:`, errors);
    added = { ...fields, included: true, recurring: true, kind, parentId: kind === target ? null : target };
  }
  if (failed(errors)) return { fields: errors };

  const error = await run(async () => {
    if (op.startsWith("status:")) {
      if (op.slice(7) === "VALIDATED") await validateBudget(user.householdId, budgetId, parseDay(todayIn(user.household.timezone))!);
      else await setBudgetStatus(user.householdId, budgetId, "DRAFT");
      return;
    }
    if (changed.size) await saveItems(user.householdId, budgetId, changed);
    if (op.startsWith("remove:")) await removeItem(user.householdId, budgetId, op.slice(7));
    if (op.startsWith("move:")) await moveItem(user.householdId, budgetId, op.slice(op.indexOf(":", 5) + 1), op.startsWith("move:up:") ? "up" : "down");
    if (added) await addItem(user.householdId, budgetId, added);
  });
  const message = op.startsWith("status:") ? (op.endsWith("VALIDATED") ? "Budget validated." : "Budget reopened as a draft.")
    : op.startsWith("remove:") ? "Line removed." : op.startsWith("add:") ? "Line added." : op.startsWith("move:") ? undefined : "Budget saved.";
  return error ?? done(`/budget?b=${encodeURIComponent(budgetId)}`, message);
}

/** Import of an exported file (`file`): the file's budget period becomes identical to the source database's.
 * ADMIN only: the import creates and changes categories, charges and loans, and replaces every member's transactions. */
export async function importBudgetAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  const file = fd.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Choose an exported file (.json)." };
  if (file.size > 1_000_000) return { error: "File too large (1 MB maximum)." }; // Server Actions limit
  let id: string | null = null;
  return (await run(async () => (id = await importBudget(user.householdId, parseBudgetFile(await file.text()))))) ?? done(id ? `/budget?b=${encodeURIComponent(id)}` : "/budget", "Budget imported.");
}

// --- Fixed charges ---

function chargeFields(fd: FormData, errors: Errors): ChargeInput {
  const dueDay = Number(str(fd, "dueDay"));
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) errors.dueDay ??= "Invalid day: between 1 and 31.";
  const startMonth = parseMonth(str(fd, "startMonth"));
  if (!startMonth) errors.startMonth ??= "Invalid month.";
  const rawEnd = str(fd, "endMonth");
  const endMonth = rawEnd ? parseMonth(rawEnd) : null;
  if (rawEnd && !endMonth) errors.endMonth ??= "Invalid month.";
  const categoryId = str(fd, "categoryId");
  if (!categoryId) errors.categoryId ??= "Required field.";
  return {
    active: fd.get("active") === "on",
    name: requiredField(fd, "name", errors), dueDay, categoryId,
    startMonth: startMonth ?? new Date(0), endMonth, shared: sharedField(fd) ?? true,
  };
}

export async function createChargeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  const errors: Errors = {};
  const input = chargeFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  return (await run(() => createCharge(householdId, input))) ?? done("/charges", "Charge created.");
}

export async function updateChargeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  const errors: Errors = {};
  const input = chargeFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  return (await run(() => updateCharge(householdId, str(fd, "id"), input))) ?? done("/charges", "Charge updated.");
}

export async function deleteChargeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  return (await run(() => deleteCharge(householdId, str(fd, "id")))) ?? done("/charges", "Charge deleted.");
}

/** Marks a charge paid for the month: creates the actual expense (entered amount and date, paid by the user). */
export async function payChargeAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const month = parseMonth(str(fd, "month"));
  if (!month) return { error: "Invalid month." };
  const errors: Errors = {};
  const amount = amountField(fd, errors);
  const occurredOn = dayField(fd, errors);
  if (failed(errors)) return { fields: errors };
  // Allow-list: only the fixed value "calendar" changes the return page.
  return (await run(() => payCharge(user.householdId, user.id, str(fd, "id"), month, amount, occurredOn)))
    ?? done(`${str(fd, "back") === "calendar" ? "/calendar" : "/charges"}?m=${formatMonth(month)}`, "Payment recorded.");
}

// --- Loans ---

/** Optional amount field: empty → `empty`; `min0` accepts 0. */
function optionalCents(fd: FormData, name: string, errors: Errors, empty: number | null, min0: boolean) {
  const raw = str(fd, name);
  if (!raw) return empty;
  const cents = parseCents(raw, { allowSigned: min0 });
  if (cents === null || cents < 0) errors[name] ??= min0 ? "Invalid amount: 0 or more (e.g. 15 or 12.50)." : AMOUNT_ERROR;
  return cents ?? 0;
}

/**
 * Simple loan (empty principal): name, first due date, number and amount of instalments → rate 0, principal = amount × number.
 * Principal entered: amortizing loan (rate required, payment computed when empty).
 */
function loanFields(fd: FormData, errors: Errors): LoanInput {
  const termMonths = Number(str(fd, "termMonths"));
  if (!Number.isInteger(termMonths) || termMonths < 1 || termMonths > 600) errors.termMonths ??= "Invalid number: between 1 and 600 instalments.";
  const payment = optionalCents(fd, "payment", errors, null, false);
  const simple = !str(fd, "principal");
  if (simple && payment === null) errors.payment ??= "Enter the amount of each instalment.";
  const principal = simple ? (payment ?? 0) * termMonths : parseCents(str(fd, "principal"));
  if (principal === null) errors.principal ??= AMOUNT_ERROR;
  // "3.45" → 3450 (thousandths of a percent); empty for a simple loan = 0
  const rate = /^(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(str(fd, "annualRate") || (simple ? "0" : ""));
  const annualRate = rate ? Number(rate[1]) * 1000 + Number((rate[2] ?? "").padEnd(3, "0")) : -1;
  if (annualRate < 0 || annualRate > 50_000) errors.annualRate ??= "Invalid rate: between 0 and 50%, at most 3 decimals (e.g. 3.45).";
  const firstDue = parseDay(str(fd, "firstDue"));
  if (!firstDue) errors.firstDue ??= "Invalid date.";
  const categoryId = str(fd, "categoryId");
  if (!categoryId) errors.categoryId ??= "Required field.";
  return {
    name: requiredField(fd, "name", errors), categoryId, firstDue: firstDue ?? new Date(0),
    principal: principal ?? 0, annualRate, termMonths,
    payment, insurance: optionalCents(fd, "insurance", errors, 0, true)!,
  };
}

export async function createLoanAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  const errors: Errors = {};
  const input = loanFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  let id = "";
  return (await run(async () => (id = (await createLoan(householdId, input)).id))) ?? done(`/loans/${id}`, "Loan created.");
}

export async function updateLoanAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  const id = str(fd, "id");
  const errors: Errors = {};
  const input = loanFields(fd, errors);
  if (failed(errors)) return { fields: errors };
  return (await run(() => updateLoan(householdId, id, input))) ?? done(`/loans/${id}`, "Loan updated.");
}

export async function deleteLoanAction(_: FormState, fd: FormData): Promise<FormState> {
  const { householdId } = await requireUser();
  return (await run(() => deleteLoan(householdId, str(fd, "id")))) ?? done("/loans", "Loan deleted.");
}

/** Early repayment: creates the actual expense (loan category, paid by the user). */
export async function prepayLoanAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const id = str(fd, "id");
  const errors: Errors = {};
  const amount = amountField(fd, errors);
  const occurredOn = dayField(fd, errors);
  const mode = str(fd, "mode");
  if (mode !== "REDUCE_TERM" && mode !== "REDUCE_PAYMENT") errors.mode ??= "Choose a mode.";
  if (failed(errors)) return { fields: errors };
  return (await run(() => prepay(user.householdId, user.id, id, amount, occurredOn, mode as "REDUCE_TERM", idempotencyKey(fd)))) ?? done(`/loans/${id}`, "Early repayment recorded.");
}

// --- Reports (nothing is written to the budget or transactions without an explicit click) ---

/** On-demand report (MANUAL): today's, or review of a budget period (`budgetId`, else the last closed one); optional `provider` = one-off try, else the household preference. */
export async function analyzeAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const errors: Errors = {};
  const provider = providerField(fd, "provider", user.household, errors) ?? undefined;
  if (failed(errors)) return { fields: errors };
  const kind = str(fd, "kind") === "MONTHLY" ? "MONTHLY" : "DAILY";
  const budgetId = str(fd, "budgetId") || undefined;
  let id = "";
  return (await run(async () => (id = (await requestReport(user, kind, parseDay(todayIn(user.household.timezone))!, "MANUAL", { provider, budgetId, locale: (await getI18n()).locale })).id))) ?? done(`/reports?id=${encodeURIComponent(id)}`, "Report queued. It will be ready in a moment.", { type: "info" });
}

/** Preparing a budget: proposed split of what's left over the variable expenses. */
export async function planAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const budgetId = str(fd, "budgetId");
  if (!budgetId) return { error: "Item not found." };
  let id = "";
  return (await run(async () => (id = (await requestReport(user, "PLAN", parseDay(todayIn(user.household.timezone))!, "MANUAL", { budgetId, locale: (await getI18n()).locale })).id))) ?? done(`/reports?id=${encodeURIComponent(id)}`, "Budget proposal queued. It will be ready in a moment.", { type: "info" });
}

/** Budget as a ready-to-paste prompt for an external assistant (ChatGPT, Claude…). */
export async function exportBudgetPromptAction(budgetId: string): Promise<{ text?: string; error?: string }> {
  const user = await requireUser();
  let text = "";
  const failed = await run(async () => { text = await exportBudgetPrompt(user, budgetId, parseDay(todayIn(user.household.timezone))!, (await getI18n()).locale); });
  return failed ? { error: failed.error ?? "Export failed." } : { text };
}

export async function applyPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const id = str(fd, "reportId");
  let n = 0;
  const edited = new Map<string, number>();
  for (const [key, value] of fd) if (key.startsWith("allocation:")) {
    const amount = parseCents(String(value), { allowSigned: true });
    if (amount === null || amount < 0 || edited.has(key.slice(11))) return { error: "Include every line and allocate exactly the available amount." };
    edited.set(key.slice(11), amount);
  }
  return (await run(async () => (n = await applyPlan(user, id, edited.size ? edited : undefined)))) ?? done(`/reports?id=${encodeURIComponent(id)}`, "Allocation applied: {n} budget line(s) updated.", { vars: { n } });
}

export async function retryReportAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const id = str(fd, "reportId");
  return (await run(() => retryReport(user, id))) ?? done(`/reports?id=${encodeURIComponent(id)}`, "Report queued again.", { type: "info" });
}
export async function undoPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const id = str(fd, "reportId");
  return (await run(() => undoPlan(user, id))) ?? done(`/reports?id=${encodeURIComponent(id)}`, "The previous allocation has been restored.");
}

// --- MCP access (an external AI client acting as the admin who created the token) ---

/** Public address of the app: APP_URL, else what the proxy/browser sent. */
async function appUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"}`;
}

export async function createApiTokenAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  const errors: Errors = {};
  const label = requiredField(fd, "label", errors).slice(0, 60);
  if (failed(errors)) return { fields: errors };
  const { token } = await createApiToken(admin.householdId, admin.id, label);
  revalidatePath("/settings");
  return { reveal: { token, command: `claude mcp add --transport http foyra ${await appUrl()}/api/mcp --header "Authorization: Bearer ${token}"` } };
}

export async function revokeApiTokenAction(_: FormState, fd: FormData): Promise<FormState> {
  const admin = await requireAdmin();
  return (await run(() => revokeApiToken(admin.householdId, str(fd, "id")))) ?? done("/settings", "Access revoked.");
}
