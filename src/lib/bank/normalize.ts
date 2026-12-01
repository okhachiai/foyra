import { createHash } from "node:crypto";

/**
 * Libellé bancaire brut → « clé marchand » stable, qui regroupe les dépenses similaires et porte les règles.
 * « PAIEMENT CB 2711 PARIS CARREFOUR MARKET CARTE 4974XXXX1234 » → « PARIS CARREFOUR MARKET »
 */
const PREFIXES = [
  String.raw`PAIEMENT\s+(?:PAR\s+)?(?:CB|CARTE)`, String.raw`PAIEMENT\s+PSC`, String.raw`CARTE\s+X?\d{4}`, String.raw`FACTURE\s+CARTE`,
  String.raw`ACHAT\s+CB`, "CB", String.raw`PRLV\s+SEPA`, String.raw`PRELEVEMENT\s+SEPA`, "PRELEVEMENT", "PRLV",
  String.raw`VIR(?:EMENT)?\s+SEPA\s+(?:RECU|EMIS)?`, String.raw`VIR(?:EMENT)?\s+INST(?:ANTANE)?\s+(?:RECU|EMIS)?`,
  String.raw`VIR(?:EMENT)?\s+(?:RECU|EMIS|PERMANENT)`, String.raw`VIR(?:EMENT)?`, String.raw`RETRAIT\s+DAB`, "RETRAIT",
  String.raw`DE\s*:`, String.raw`POUR\s*:`,
];
const PREFIX_RE = new RegExp(String.raw`^(?:(?:${PREFIXES.join("|")})\b\s*)+`);
const NOISE = [
  /\bCARTE\s+\S*\d\S*/g,
  /\b(?:REF|RUM|ID|MDT|NUM|N°)\s*[:.]?\s*\S+/g,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
  /\b\d{4,}\b/g,
  /\b\S*\d{3,}\S*\b/g,
  /[*#:/\\_.,;'"()[\]-]+/g,
];
const CARD_TAIL = /\s\d{1,2}\/\d{0,4}(?:\s.*)?$|\s\d{1,2}$/;
const CARTE_FRAGMENT = /\s(?:C|CA|CAR|CART|CARTE)(?:\s+X\S*)?\s*$/;
const MAX_WORDS = 4;

export const stripAccents = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "");

export function merchantKey(label: string): string {
  let s = stripAccents(label || "").toUpperCase().replace(/\s+/g, " ").trim();
  s = s.replace(PREFIX_RE, "");
  // paiement carte CIC : « COMMERCANT VILLE JJ/MM CARTE X344 », souvent tronqué à 32 caractères
  s = s.replace(CARD_TAIL, "").replace(CARTE_FRAGMENT, "");
  for (const rx of NOISE) s = s.replace(rx, " ");
  const words = s.split(/\s+/).filter((w) => w && !/^\d+$/.test(w));
  return words.slice(0, MAX_WORDS).join(" ") || stripAccents(label || "?").toUpperCase().trim().slice(0, 40);
}

/** Clé sans nom de commerce (« T C2520… CARTE X308 », « 2 PAIEMENTS … T ») : ne jamais en faire une règle, elle avalerait des opérations sans rapport. */
export const isOpaqueKey = (key: string) => key.length < 3 || /^(?:T|\d* ?PAIEMENTS?(?: T)?)$/.test(key);

/** Le motif d'une règle doit former des mots entiers de la clé (« T » ne doit pas toucher « TCL LYON »). */
export const keyHasPattern = (key: string, pattern: string) => ` ${key} `.includes(` ${pattern} `);

/** Identifiant stable d'une opération ; `occurrence` distingue deux opérations identiques le même jour. */
export const dedupeKey = (bookingDate: string, amountCents: number, label: string, occurrence: number) =>
  createHash("sha1").update(`${bookingDate}|${amountCents}|${stripAccents(label).toUpperCase().replace(/\s+/g, " ").trim()}|${occurrence}`).digest("hex");
