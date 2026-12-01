import { stripAccents } from "./normalize";

/** Règles par défaut : catégorie → motifs (mot entier dans la clé marchand ou le libellé complet). */
export const DEFAULT_RULES: Record<string, string> = {
  "Crédits & prêts": "ECH PRET|ECHEANCE PRET|MENSUALITE PRELEVEE|COFIDIS|CETELEM|SOFINCO|FLOA|ONEY|AMZ INSTALLMENTS",
  "Virements internes": "VIR C C|VIR CC|VIREMENT INTERNE",
  Logement: "LOYER|SCI|FONCIA|NEXITY|CITYA|SYNDIC|AGENCE IMMOBILIERE|HABITAT|EDF|ENGIE|ALPIQ|OHM ENERGIE|MINT ENERGIE|EKWATEUR|ENI GAS|TOTALENERGIES ELEC|VEOLIA|SUEZ|SAUR|EAU DE|ASSURANCE HABITATION|MULTIRISQUE HABITATION",
  Épargne: "LIVRET|LDDS|LEP|PEL|PEA|ASSURANCE VIE|EPARGNE",
  Alimentation: "CARREFOUR|LECLERC|AUCHAN|LIDL|ALDI|INTERMARCHE|MONOPRIX|FRANPRIX|CASINO|PICARD|BIOCOOP|NATURALIA|SUPER U|HYPER U|U EXPRESS|SYSTEME U|GRAND FRAIS|MAGASIN U|NETTO|LEADER PRICE|CORA|BOULANGERIE",
  Voiture: "NORAUTO|FEU VERT|SPEEDY|MIDAS|DEKRA|AUTOSUR|ASSURANCE AUTO|AUTOMOBILE",
  Transports: "SNCF|RATP|NAVIGO|UBER|BOLT|BLABLACAR|APRR|SANEF|VINCI AUTOROUTES|AREA|PEAGE|INDIGO|PARKING|TOTALENERGIES|TOTAL ACCESS|ESSO|SHELL|AVIA|STATION|CARBURANT",
  Abonnements: "NETFLIX|SPOTIFY|DEEZER|DISNEY|CANAL|AMAZON PRIME|PRIME VIDEO|APPLE COM|GOOGLE|YOUTUBE|CLAUDE AI|OPENAI|ANTHROPIC|ADOBE|MICROSOFT|FREE MOBILE|FREE TELECOM|SFR|ORANGE|BOUYGUES|SOSH|RED BY SFR|BASIC FIT|FITNESS PARK",
  Animaux: "GOODFLAIR|VETERINAIRE|VETO|CLINIQUE VETERINAIRE|ANIMALERIE|ZOOPLUS|MAXI ZOO|MEDOR|TRUFFAUT|JARDILAND|BITIBA|WANIMO|ANIMALIS|TOILETTAGE|CROQUETTE",
  Santé: "CGRM|PHARMACIE|PHARMA|DOCTOLIB|LABORATOIRE|DENTISTE|OPTIC|CPAM|MUTUELLE|HARMONIE|MGEN|HUMANIS|HENNER|PREVOYANCE|ALAN",
  "Impôts & taxes": "DGFIP|IMPOT|FINANCES PUBLIQUES|TRESOR PUBLIC",
  "Banque & frais": "COTIS|COTISATION|FRAIS|INTERETS|COMMISSION|AGIOS|INTERETS DEBITEURS",
  "Restaurants & sorties": "RESTAURANT|BRASSERIE|MCDONALD|BURGER KING|KFC|DELIVEROO|UBER EATS|STARBUCKS|PAUL",
  Shopping: "AMAZON|FNAC|DARTY|DECATHLON|IKEA|LEROY MERLIN|CASTORAMA|ZARA|H M|KIABI|CDISCOUNT",
  "Retraits espèces": "RETRAIT",
  Primes: "PRIME|INTERESSEMENT|PARTICIPATION|13EME MOIS|BONUS",
  Revenus: "INTERETS NETS VERSES|SALAIRE|NET A PAYER|PAIE|CAF|POLE EMPLOI|FRANCE TRAVAIL|REMBOURSEMENT CPAM",
};

/** Catégories dont la règle ne vaut que pour une rentrée (« SALAIRE » au débit n'est pas un revenu). */
export const INCOME_CATEGORIES = new Set(["Primes", "Revenus"]);

export type Rule = { pattern: string; category: string; builtin: boolean; income: boolean };

export const defaultRules = (): Rule[] =>
  Object.entries(DEFAULT_RULES).flatMap(([category, spec]) =>
    spec.split("|").map((p) => p.trim()).filter(Boolean).map((pattern) => ({ pattern, category, builtin: true, income: INCOME_CATEGORIES.has(category) })),
  );

const words = (s: string) => ` ${stripAccents(s).toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim()} `;

/**
 * Règles perso d'abord (contient le motif), puis les règles par défaut, les plus spécifiques (motif long) en tête.
 * `refundOf` : catégorie de dépense → sa catégorie de remboursement (une rentrée chez la mutuelle devient « Remboursement »).
 */
export function matchRule(rules: Rule[], merchantKey: string, rawLabel = "", amountCents = 0, refundOf: Record<string, string> = {}): Rule | null {
  const hay = ` ${merchantKey} `, full = words(rawLabel);
  const sorted = [...rules].sort((a, b) => Number(a.builtin) - Number(b.builtin) || b.pattern.length - a.pattern.length);
  for (const r of sorted) {
    if (r.builtin) {
      if (r.income && amountCents <= 0) continue;
      if (!hay.includes(` ${r.pattern} `) && !full.includes(` ${r.pattern} `)) continue;
    } else if (!hay.includes(r.pattern)) continue;
    return amountCents > 0 && !r.income && refundOf[r.category] ? { ...r, category: refundOf[r.category], income: true } : r;
  }
  return null;
}
