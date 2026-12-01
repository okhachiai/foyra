/** Lecture des relevés OFX (export CIC) : 1.x SGML (balises feuilles non fermées) et 2.x XML. */
export type RawTx = { bookingDate: string; amountCents: number; label: string; ref: string | null; transfer?: boolean /* virement : candidat à l'appariement entre comptes */ };
export type OfxStatement = {
  accountId: string; bankId: string | null; kind: "bank" | "card"; currency: string | null;
  balanceCents: number | null; balanceDate: string | null; transactions: RawTx[]; savings?: boolean;
};
export class OfxFormatError extends Error {}

/** « -1 234,56 », « 1234.56 », « 12,5 € » → centimes. */
export function parseAmount(input: string): number {
  let s = (input ?? "").replace(/[\s  €]/g, "");
  if (!s) return 0;
  const neg = s.startsWith("-") || (s.startsWith("(") && s.endsWith(")"));
  s = s.replace(/^[-+(]+|[-+)]+$/g, "");
  s = s.includes(",") && s.includes(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) throw new OfxFormatError(`Unreadable amount: ${input}`);
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return neg ? -cents : cents;
}

/** « 20261127 », « 20261127120000.000[+1:CET] » → « 2026-11-27 ». */
export function parseOfxDate(s: string): string {
  const m = /^\s*(\d{4})(\d{2})(\d{2})/.exec(s ?? "");
  if (!m) throw new OfxFormatError(`Unreadable date: ${s}`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const CHARSETS: Record<string, string> = { "1252": "windows-1252", "ISO-8859-1": "latin1", "8859-1": "latin1", "UTF-8": "utf-8" };
function decode(data: Uint8Array): string {
  const head = Buffer.from(data.subarray(0, 600)).toString("latin1");
  const enc = /encoding=["']([\w-]+)["']/i.exec(head)?.[1] ?? CHARSETS[(/CHARSET\s*:\s*(\S+)/i.exec(head)?.[1] ?? "").toUpperCase()];
  for (const e of [enc, "utf-8", "windows-1252"]) {
    if (!e) continue;
    try { return new TextDecoder(e, { fatal: true }).decode(data).replace(/^﻿/, ""); } catch { /* essaie l'encodage suivant */ }
  }
  return Buffer.from(data).toString("latin1");
}

const ENTITIES: [string, string][] = [["&amp;", "&"], ["&lt;", "<"], ["&gt;", ">"], ["&quot;", '"'], ["&apos;", "'"], ["&nbsp;", " "]];
const leaf = (block: string, tag: string) => {
  const m = new RegExp(`<${tag}>([^<]*)`, "i").exec(block);
  return m ? ENTITIES.reduce((v, [k, r]) => v.replaceAll(k, r), m[1].trim()) : null;
};
const blocks = (text: string, tag: string) => [...text.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, "gis"))].map((m) => m[1]);

function label(name: string | null, memo: string | null) {
  const n = (name ?? "").trim(), m = (memo ?? "").trim();
  if (!m || n.toUpperCase().includes(m.toUpperCase())) return n || m || "Transaction";
  if (n && m.toUpperCase().includes(n.toUpperCase())) return m;
  return `${n} ${m}`.trim();
}

export function parseOfx(data: Uint8Array): OfxStatement[] {
  const text = decode(data);
  if (!/<OFX>/i.test(text)) throw new OfxFormatError("Not an OFX statement (missing <OFX> tag).");
  const out: OfxStatement[] = [];
  for (const [kind, rs, acctTag] of [["bank", "STMTRS", "BANKACCTFROM"], ["card", "CCSTMTRS", "CCACCTFROM"]] as const) {
    for (const st of blocks(text, rs)) {
      const acct = blocks(st, acctTag)[0] ?? "";
      const accountId = leaf(acct, "ACCTID");
      if (!accountId) throw new OfxFormatError("Account number (ACCTID) not found.");
      const bal = blocks(st, "LEDGERBAL")[0] ?? "";
      const amt = leaf(bal, "BALAMT"), dt = leaf(bal, "DTASOF");
      const s: OfxStatement = {
        accountId, bankId: leaf(acct, "BANKID"), kind, currency: leaf(st, "CURDEF"),
        balanceCents: amt ? parseAmount(amt) : null, balanceDate: dt ? parseOfxDate(dt) : null, transactions: [],
      };
      for (const tr of blocks(st, "STMTTRN")) {
        const a = leaf(tr, "TRNAMT"), d = leaf(tr, "DTPOSTED") ?? leaf(tr, "DTUSER");
        if (a === null || !d) continue;
        s.transactions.push({ bookingDate: parseOfxDate(d), amountCents: parseAmount(a), label: label(leaf(tr, "NAME") ?? leaf(tr, "PAYEE"), leaf(tr, "MEMO")), ref: leaf(tr, "FITID") || null });
      }
      out.push(s);
    }
  }
  if (!out.length) throw new OfxFormatError("No account statement (STMTRS) in the file.");
  return out;
}
