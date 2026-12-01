import { decodeEntities, parseCsv } from "./csv";
import { OfxFormatError, parseAmount, type OfxStatement, type RawTx } from "./ofx";
import { stripAccents } from "./normalize";

/**
 * Exports CSV Revolut (français et anglais) → mêmes relevés que l'OFX.
 * Le CSV n'a pas d'IBAN : un seul profil Revolut par foyer (courant + poche d'épargne). // ponytail : 2e profil = nom de compte par fichier
 */
export const REVOLUT_CURRENT = "REVOLUT-COURANT";
export const REVOLUT_SAVINGS = "REVOLUT-EPARGNE";

const norm = (s: string) => stripAccents(s).toLowerCase().trim();
const COLS = {
  type: ["type"], product: ["produit", "product"], start: ["date de debut", "started date"], description: ["description"],
  amount: ["montant", "amount"], fee: ["frais", "fee"], currency: ["devise", "currency"], state: ["etat", "state"],
};
const find = (header: string[], names: string[]) => header.findIndex((h) => names.includes(norm(h)));
const currentCols = (header: string[]) => {
  const idx = Object.fromEntries(Object.entries(COLS).map(([k, v]) => [k, find(header, v)])) as Record<keyof typeof COLS, number>;
  return Object.values(idx).every((i) => i >= 0) ? idx : null;
};
const isSavings = (header: string[]) => ["date", "description", "argent entrant", "argent sortant"].every((n) => header.some((h) => norm(h) === n));

export const isRevolut = (rows: string[][]) => !!rows[0] && (!!currentCols(rows[0]) || isSavings(rows[0]));

const COMPLETED = new Set(["termine", "completed"]);
const TRANSFER_TYPES = new Set(["virement", "ajout de fonds", "transfer", "topup", "top-up"]);
const PRODUCTS: Record<string, string> = { "valeur actuelle": REVOLUT_CURRENT, current: REVOLUT_CURRENT, depot: REVOLUT_SAVINGS, savings: REVOLUT_SAVINGS, deposit: REVOLUT_SAVINGS };

function statement(accountId: string, transactions: RawTx[]): OfxStatement {
  return { accountId, bankId: null, kind: "bank", currency: "EUR", balanceCents: null, balanceDate: null, transactions, ...(accountId === REVOLUT_SAVINGS && { savings: true }) };
}

function parseCurrent(rows: string[][], c: Record<keyof typeof COLS, number>): OfxStatement[] {
  const byAccount = new Map<string, RawTx[]>();
  const seen = new Map<string, number>();
  for (const r of rows.slice(1)) {
    if (!COMPLETED.has(norm(r[c.state] ?? "")) || (r[c.currency] ?? "").trim().toUpperCase() !== "EUR") continue;
    const account = PRODUCTS[norm(r[c.product] ?? "")];
    if (!account) throw new OfxFormatError(`Unknown Revolut product: ${r[c.product]}`);
    const started = (r[c.start] ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}/.test(started)) throw new OfxFormatError(`Unreadable date: ${started}`);
    const amountCents = parseAmount(r[c.amount]) - parseAmount(r[c.fee] ?? "");
    const label = decodeEntities((r[c.description] ?? "").trim()) || "Transaction";
    const sig = `${account}|${started}|${amountCents}|${label}`;
    const n = seen.get(sig) ?? 0;
    seen.set(sig, n + 1);
    const tx: RawTx = { bookingDate: started.slice(0, 10), amountCents, label, ref: `${started}|${amountCents}|${label}|${n}`, ...(TRANSFER_TYPES.has(norm(r[c.type] ?? "")) && { transfer: true }) };
    (byAccount.get(account) ?? byAccount.set(account, []).get(account)!).push(tx);
  }
  return [...byAccount].map(([id, txs]) => statement(id, txs));
}

const MONTHS = ["janv", "fevr", "mars", "avr", "mai", "juin", "juil", "aout", "sept", "oct", "nov", "dec"];
function frDate(s: string): string {
  const m = /^(\d{1,2})\s+([^\s.]+)\.?\s+(\d{4})$/.exec(s.trim());
  const mo = m ? MONTHS.findIndex((p) => norm(m[2]).startsWith(p)) : -1;
  if (!m || mo < 0) throw new OfxFormatError(`Unreadable date: ${s}`);
  return `${m[3]}-${String(mo + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

function parseSavings(rows: string[][]): OfxStatement[] {
  const h = rows[0].map(norm);
  const [date, desc, inc, out] = ["date", "description", "argent entrant", "argent sortant"].map((n) => h.indexOf(n));
  const txs: RawTx[] = rows.slice(1).map((r) => {
    const label = decodeEntities((r[desc] ?? "").trim()) || "Transaction";
    const amountCents = parseAmount(r[inc] ?? "") - parseAmount(r[out] ?? "");
    return { bookingDate: frDate(r[date] ?? ""), amountCents, label, ref: null, ...(/^(depot|retrait)\b/.test(norm(label)) && { transfer: true }) };
  });
  return [statement(REVOLUT_SAVINGS, txs)];
}

export function parseRevolut(text: string): OfxStatement[] {
  const rows = parseCsv(text);
  if (rows[0]) {
    const cols = currentCols(rows[0]);
    if (cols) return parseCurrent(rows, cols);
    if (isSavings(rows[0])) return parseSavings(rows);
  }
  throw new OfxFormatError("Not a Revolut export (unexpected CSV columns).");
}
