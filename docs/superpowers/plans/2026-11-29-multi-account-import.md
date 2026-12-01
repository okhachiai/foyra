# Multi-account import and automatic budgets — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import several OFX / Revolut CSV files at once into per-owner bank accounts, and open a draft budget at each salary.

**Architecture:** Every reader returns the existing `OfxStatement[]`, so `planImport` (dedupe, internal-transfer pairing, rules) is reused with two small extensions. A new `BankAccount` table gives each account an owner (a member or joint). `syncSalaryBudgets` is an idempotent function that reads salaries from the database, groups them into cycles with a pure `planCycles`, and creates or completes draft budgets through the existing `createBudget`.

**Tech Stack:** Next.js 15 Server Actions, Prisma 6 + PostgreSQL, Vitest (DB tests on `localhost:5433`, see `vitest.config.ts`). Run commands with the `rtk` prefix (project CLAUDE.md).

**Spec:** `docs/superpowers/specs/2026-11-29-multi-account-import-design.md`

## Global Constraints
- No new dependency (no PDF reader in this plan: PDF is postponed until a real sample exists).
- Files: at most 10 per send, 5 MB each; readers pick the format from the content, not the extension.
- Revolut: only `TERMINÉ`/`COMPLETED` rows in EUR; net amount = `Montant − Frais`; date = `Date de début`; account numbers `REVOLUT-COURANT` and `REVOLUT-EPARGNE`.
- Salary = INCOME on a `CURRENT` account, in the household's "Revenus" category, whose label matches `/SALAIRE|PAIE|NET A PAYER/` or whose merchant key matches a `CategoryRule` pointing at that category; only the last 12 months.
- Cycle = `[salary date, same day next month − 1]`; budgets created by the sync are always `DRAFT`; validated budgets and budgets without a sync-created income line are never modified.
- Joint account: `paidById` = importer, `shared = true`. Personal account: `paidById` = owner, `shared = false`. Owner must belong to the household.
- Server messages are English source text with FR and AR translations in `src/lib/i18n/fr.ts` and `ar.ts`.
- Test fixtures use invented names, never the real statements.
- Commit steps run only if the user has approved committing; otherwise skip them.

## Review Focus
- Replaying the same files adds no operation, no budget and no salary line (tasks 5, 8).
- A returned (`RENVOYÉ`), pending or non-EUR Revolut row never becomes an operation (task 2).
- A draft budget the user filled by hand is not touched by the salary sync, even when a salary date falls inside it (task 8).
- A CSV that is not a Revolut export, a CSV with quoted commas, BOM or CRLF, and a file over the limit give a clear error, never a crash (tasks 1, 3, 9).
- An owner id from another household is rejected (task 5).

## File Structure
- Create `src/lib/bank/csv.ts` — CSV tokenizer, HTML entity decoding.
- Create `src/lib/bank/revolut.ts` — Revolut current-account and savings-statement readers.
- Create `src/lib/bank/read.ts` — `readStatements`: picks OFX or Revolut reader.
- Create `src/lib/bank/salary.ts` — `planCycles` (pure) and `syncSalaryBudgets` (DB).
- Modify `src/lib/bank/ofx.ts` (types), `import.ts`, `rules.ts`, `src/lib/budget.ts`, `src/app/actions.ts`, `src/app/form.tsx`, `src/app/(app)/transactions/import-form.tsx`, `src/lib/i18n/{fr,ar}.ts`, `prisma/schema.prisma`.
- Create migration `prisma/migrations/20261129000000_bank_accounts/migration.sql`.
- Tests next to the code: `csv.test.ts`, `revolut.test.ts`, `salary.test.ts`, `salary.db.test.ts`; extend `bank.test.ts`, `import.db.test.ts`.

---

### Task 1: CSV tokenizer
**Files:** Create `src/lib/bank/csv.ts`, Test `src/lib/bank/csv.test.ts`
**Interfaces:** Produces `parseCsv(text: string): string[][]` and `decodeEntities(s: string): string`.

- [ ] **Step 1: Failing tests** in `csv.test.ts`: `parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')` equals `[["a","b"],["x, y",'say "hi"']]`; a trailing empty line yields no row; `decodeEntities("Compte d&#39;épargne &amp; Co")` equals `"Compte d'épargne & Co"`.
- [ ] **Step 2:** `rtk vitest run src/lib/bank/csv.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** both functions (RFC 4180 quotes, BOM stripped, CRLF or LF; numeric `&#NN;` plus `&amp; &lt; &gt; &quot; &apos; &nbsp;`).
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(bank): CSV tokenizer`.

### Task 2: Revolut readers
**Files:** Modify `src/lib/bank/ofx.ts` (add `transfer?: boolean` to `RawTx`, `savings?: boolean` to `OfxStatement`); Create `src/lib/bank/revolut.ts`; Test `revolut.test.ts`.
**Interfaces:** Consumes `parseCsv`, `decodeEntities`, `parseAmount` (ofx.ts), `OfxFormatError`. Produces `isRevolut(rows: string[][]): boolean` and `parseRevolut(text: string): OfxStatement[]`.

- [ ] **Step 1: Failing tests** with an inline fixture in the real header format (invented names). Assertions:
  - current CSV with `Produit` « Valeur actuelle » and « Dépôt » yields two statements, `REVOLUT-COURANT` and `REVOLUT-EPARGNE` (`savings: true`);
  - a card payment `-3.80`, fee `0.00` → `amountCents -380`, `bookingDate` from `Date de début`, `transfer` falsy;
  - `Type` « Virement » and « Ajout de fonds » rows have `transfer: true`;
  - an interest row `0.06` with fee `0.02` → `4`;
  - a row with state `RENVOYÉ` and a row with `Devise` USD are absent;
  - the English header (`Product,Started Date,Amount,Fee,Currency,State`, state `COMPLETED`, products Current/Savings) gives the same result;
  - savings statement (`Date,Description,Intérêts bruts,Argent entrant,Argent sortant,Solde`): `"1 450,00€"` in `Argent entrant` → `145000`; `Argent sortant` `"270,00€"` → `-27000`; date `1 nov. 2026` → `2026-11-01`; `&#39;` decoded; « Dépôt »/« Retrait » rows `transfer: true`, interest rows not;
  - `isRevolut` is false for `a,b\n1,2` and `parseRevolut("a,b\n1,2")` throws `OfxFormatError`.
- [ ] **Step 2:** `rtk vitest run src/lib/bank/revolut.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Find columns by header name (FR and EN lists), not position. French month prefixes: janv févr mars avr mai juin juil août sept oct nov déc. An empty or unknown product → `OfxFormatError`. Statement `balanceCents`/`balanceDate`: null.
- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(bank): read Revolut CSV exports`.

### Task 3: Reader dispatch
**Files:** Create `src/lib/bank/read.ts`; extend `bank.test.ts`.
**Interfaces:** Consumes `parseOfx`, `parseRevolut`, `isRevolut`, `parseCsv`. Produces `type StatementFile = { name: string; data: Uint8Array }` and `readStatements(files: StatementFile[]): OfxStatement[]`.

- [ ] **Step 1: Failing tests:** an OFX buffer and a Revolut CSV buffer in one call return both accounts; a file not matching either throws `OfxFormatError` whose message names the file; 11 files throws `OfxFormatError` (limit 10); one file over 5 MB throws.
- [ ] **Step 2:** `rtk vitest run src/lib/bank/bank.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Content sniffing: contains `<OFX` (case-insensitive) → OFX; else decode UTF-8 and try Revolut; else error. Wrap reader errors to prefix the file name.
- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(bank): read several statement files`.

### Task 4: planImport extensions
**Files:** Modify `src/lib/bank/import.ts` (`planImport`), `src/lib/bank/rules.ts`; extend `bank.test.ts`.
**Interfaces:** Consumes `RawTx.transfer`, `OfxStatement.savings`. `planImport` signature unchanged.

- [ ] **Step 1: Failing tests:**
  - a Revolut `-750` with `transfer: true` labelled « À EUR Compte d'épargne » on `REVOLUT-COURANT` pairs with a `+750` on `REVOLUT-EPARGNE` three days apart → both skipped, `transfers === 1`;
  - a CIC debit `-100` labelled `VIR REVOLUT` pairs with a Revolut credit `+100` `transfer: true` → skipped;
  - a `transfer: true` credit with no counterpart is kept as income;
  - savings dedupe: the same interest row once with a time-stamped `ref` (current CSV) and once without (statement), both on a `savings: true` statement, same day and net amount, produce the same `importKey` (importing the second after the first reports a duplicate);
  - « Intérêts nets versés pour Compte d'épargne le 5 nov. 2026 » gets the "Revenus" category.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement.** In the pairing loop treat `transferish(label) || tx.transfer` as transfer-like (carry `transfer` on the internal `Item`). For statements with `savings: true` ignore `ref` and build the key with `dedupeKey(date, amount, accountId, occurrence)` where `occurrence` counts per day + amount. Add `INTERETS NETS VERSES` to the `Revenus` rule in `DEFAULT_RULES`.
- [ ] **Step 4:** PASS (`rtk vitest run src/lib/bank`). **Step 5: Commit** `feat(bank): Revolut transfers and savings dedupe`.

### Task 5: Accounts and `importFiles`
**Files:** Modify `prisma/schema.prisma`; Create `prisma/migrations/20261129000000_bank_accounts/migration.sql`; Modify `import.ts`; update `import.db.test.ts`.
**Interfaces:** Consumes `readStatements`, `planImport`. Produces
```ts
export type AccountNeed = { number: string; savings: boolean };
export type ImportOutcome = { needOwners: AccountNeed[] } | { result: ImportResult };
export async function importFiles(householdId: string, userId: string, files: StatementFile[], owners?: Record<string, string>): Promise<ImportOutcome>;
```
`owners` maps account number → member user id, or `"joint"`. `ImportResult` gains `accountsCreated: number` and `ignored: number` (non-EUR / non-completed rows are not visible to it: set `ignored` from statements' `currency` ≠ EUR count only if the reader exposes it, else leave 0). `importOfx` is removed; callers move to `importFiles`.

- [ ] **Step 1: Schema.** Add `enum BankAccountKind { CURRENT SAVINGS }`, `model BankAccount { id, householdId, number, label, kind, ownerId String?, createdAt; @@unique([householdId, number]) }` with relations to `Household` and `User`, and `bankAccount String?` on `BudgetItem` (comment: salary line created by the sync). Write the migration by hand (CREATE TYPE, CREATE TABLE, unique index, FKs `ON DELETE CASCADE` for household and `RESTRICT` for owner, `ALTER TABLE "BudgetItem" ADD COLUMN "bankAccount" TEXT`). Run `rtk prisma generate`.
- [ ] **Step 2: Failing tests** in `import.db.test.ts` (adapt the two existing tests to `importFiles`, passing `{ "111": userId }`): first call without `owners` returns `needOwners` with the account number and imports nothing; with owners, `paidById`/`shared` follow the rules above (personal vs `"joint"`); an owner id of another household throws; replaying the same files gives `added 0`; an OFX account and a Revolut file imported together pair a CIC `-100` / Revolut `+100` transfer.
- [ ] **Step 3:** `rtk vitest run src/lib/bank/import.db.test.ts` → FAIL.
- [ ] **Step 4: Implement `importFiles`.** Read statements; find accounts missing from `BankAccount`; if any lacks an owner choice return `needOwners` (no write); otherwise create accounts (`kind` from `statement.savings`, label = number, except Revolut: "Revolut" / "Revolut épargne"), then run the existing plan, and create transactions with the per-account `paidById`/`shared`. Everything in one `prisma.$transaction`.
- [ ] **Step 5:** PASS; `rtk tsc --noEmit` clean. **Step 6: Commit** `feat(bank): bank accounts with owners`.

### Task 6: Budget plumbing for salary lines
**Files:** Modify `src/lib/budget.ts`; extend `src/lib/budget.test.ts` (follow its DB-test style).
**Interfaces:** `IncomeLine` gains optional `bankAccount?: string` (written to `BudgetItem.bankAccount` by `createBudget`). Produces `addIncomeLine(householdId: string, budgetId: string, line: IncomeLine & { bankAccount: string }): Promise<void>`.

- [ ] **Step 1: Failing tests:** `createBudget(hh, period, [{label:"Paul", amount: 200000, categoryId: null, bankAccount:"111"}])` stores the marker on that income item; `addIncomeLine` on a draft adds an included `INCOME` item with the marker and the next `sortOrder`; on a `VALIDATED` budget it throws (reuse the module's existing lock/guard).
- [ ] **Step 2:** FAIL. **Step 3: Implement** (use `lockBudget` as `addItem` does). **Step 4:** `rtk vitest run src/lib/budget.test.ts` → PASS. **Step 5: Commit** `feat(budget): salary income lines`.

### Task 7: Cycle planning (pure)
**Files:** Create `src/lib/bank/salary.ts` (pure part), Test `salary.test.ts`.
**Interfaces:** Produces
```ts
export type Salary = { account: string; date: string; amount: number; label: string }; // date YYYY-MM-DD
export type Cycle = { start: string; end: string; salaries: Salary[] };
export function planCycles(salaries: Salary[]): Cycle[];
```
- [ ] **Step 1: Failing tests:** two salaries, different accounts, same day → one cycle; second account five days later → same cycle; same account next month → second cycle and the first cycle's `end` is the day before; `2026-01-31` opens a cycle ending `2026-02-27`; input order does not matter; empty input → `[]`.
- [ ] **Step 2:** FAIL. **Step 3: Implement** per Global Constraints (a salary joins the current cycle iff its date ≤ cycle end and its account is not yet in it; otherwise it opens a new cycle and the previous `end` becomes `min(end, date − 1)`). **Step 4:** PASS. **Step 5: Commit** `feat(bank): salary cycles`.

### Task 8: `syncSalaryBudgets`
**Files:** Modify `salary.ts`; Test `salary.db.test.ts`.
**Interfaces:** Consumes `planCycles`, `createBudget`, `addIncomeLine`, `findCategory`, `merchantKey`. Produces
```ts
export type SalarySync = { created: number; completed: number; skipped: { start: string; reason: "validated" | "manual" | "overlap" }[] };
export async function syncSalaryBudgets(householdId: string, today: Date): Promise<SalarySync>;
```
- [ ] **Step 1: Failing DB tests** (household, owner user, one `CURRENT` `BankAccount`, Revenus category, INCOME transactions):
  - one salary → one draft budget `[date, +1 month −1]` with an income line carrying the account marker; calling again → `{created:0, completed:0}`;
  - a second account's salary five days later is added to that budget (`completed 1`), replayed → 0;
  - a salary on a `SAVINGS` account, an INCOME outside "Revenus", a label without a salary word and no learned rule, and a salary older than 12 months are all ignored;
  - a learned `CategoryRule` to Revenus makes an unlabelled income count as salary;
  - a draft budget with no marker line containing the date → `skipped manual`, untouched; a validated one → `skipped validated`;
  - a new cycle ending after an existing later budget's start is cut the day before it.
- [ ] **Step 2:** `rtk vitest run src/lib/bank/salary.db.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Query salaries, run `planCycles` over all of them, process cycles oldest first; a cycle whose start lies in no budget → `createBudget` with every salary of the cycle as `incomes` (label = owner's name, or account label if joint); catch `LedgerError` → `skipped overlap`.
- [ ] **Step 4:** PASS. **Step 5: Commit** `feat(bank): automatic salary budgets`.

### Task 9: Action, form and messages
**Files:** Modify `src/app/actions.ts` (`importBankAction`, `updateTransactionAction`), `src/app/form.tsx`, `src/app/(app)/transactions/import-form.tsx`, `src/lib/i18n/fr.ts`, `ar.ts`.
**Interfaces:** `FormState` gains `accounts?: { number: string; savings: boolean }[]`.

- [ ] **Step 1: Failing test** `src/lib/bank/import.action.test.ts` only if the repo already tests actions this way (see `security.authz.test.ts`); otherwise cover the logic in Task 5/8 tests and verify the UI in Step 5.
- [ ] **Step 2: `importBankAction`:** read `fd.getAll("file")`, owners from fields named `owner:<number>`; call `importFiles`; on `needOwners` return `{ accounts, notice: "Say who owns each account, then import again." }`; on result call `syncSalaryBudgets(householdId, today)` (today via `todayIn`) and finish with `done("/transactions", "{added} imported, {duplicates} already known, {transfers} internal transfers skipped, {open} to categorise. Budgets: {created} created, {completed} completed.", { vars })`; map `OfxFormatError` and `LedgerError` to `{ error }`. In `updateTransactionAction`, after `learnRule`, call `syncSalaryBudgets` when the chosen category is the "Revenus" category.
- [ ] **Step 3: Form:** `<input type="file" name="file" multiple accept=".ofx,.qfx,.csv" required>`; when `state.accounts` is present render one `<select name="owner:NUMBER">` per account (household members + "Joint account") above the button. Read the state with the existing context in `form.tsx` (export a small hook if none exists). Keep the files selected between the two submits (the form must not reset).
- [ ] **Step 4: i18n:** add every new string to `fr.ts` and `ar.ts`; update the existing "(.ofx)" labels.
- [ ] **Step 5: Verify:** `rtk tsc --noEmit`, `rtk vitest run`, then start the app (`make`/`npm run dev` per README) and import an OFX plus a Revolut CSV by hand: the owner step appears once, the second send imports, a third send adds nothing.
- [ ] **Step 6: Commit** `feat(transactions): multi-file import with owners and salary budgets`.

### Task 10: End-to-end check
**Files:** Extend `src/lib/bank/import.db.test.ts`.
- [ ] **Step 1: Test** one scenario: two OFX files (two members' personal accounts, a salary on each, 5 days apart) plus a Revolut current CSV; `importFiles` with owners then `syncSalaryBudgets` gives exactly one draft budget with two marked income lines, the Revolut `Virement de` matched to a CIC debit is skipped, replay changes nothing.
- [ ] **Step 2:** `rtk vitest run` (whole suite) → all PASS; `rtk tsc --noEmit` clean.
- [ ] **Step 3: Commit** `test(bank): multi-account import scenario`.

---
## Self-review
- Spec coverage: accounts/owners (5), multi-file + limits (3, 9), Revolut current + savings (2, 4), salary cycles + idempotence + 12 months + draft-only (6, 7, 8), summary (9). PDF intentionally absent (spec: postponed).
- Names are consistent: `importFiles`, `readStatements`, `syncSalaryBudgets`, `planCycles`, `addIncomeLine`, `IncomeLine.bankAccount`.
- Not decided here (builder's call): exact wording of French/Arabic strings and the select layout.
