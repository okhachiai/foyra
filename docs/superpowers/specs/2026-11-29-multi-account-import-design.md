# Import multi-comptes et budget automatique — design

Date : 2026-11-29. Approche retenue : **A, import direct + résumé** (choisie par l'utilisateur).

## Intention
Le foyer a plusieurs comptes : CIC perso de chacun, CIC joint, Revolut. Il dépose tous les relevés d'un coup ; l'app crée les
opérations (libellé, catégorie, bon payeur), ignore les doublons et les virements entre comptes, et ouvre un budget
brouillon à chaque salaire. Pourquoi : ne plus rien saisir à la main, voir tout de suite où part l'argent du foyer.

## Objectifs
- Plusieurs fichiers en un seul envoi : OFX/QFX (CIC), CSV Revolut (courant et épargne). PDF Revolut : à part, dès qu'un exemple existe.
- Notion de compte bancaire avec propriétaire : une personne du foyer, ou « joint ».
- Salaire détecté → budget brouillon créé ; second salaire → ajouté au budget du cycle.
- Résumé après import : comptes, opérations ajoutées / doublons / virements internes, salaires vus, budgets créés ou
  complétés, opérations « à classer ».

## Hors périmètre / anti-objectifs
- Pas de classement par IA (option C, plus tard). Aucune donnée ne quitte le serveur.
- Pas de conversion de devises : seules les lignes en EUR sont importées (les autres sont comptées dans le résumé).
- Jamais de budget validé automatiquement ; jamais de modification d'un budget validé ni d'une ligne saisie à la main.
- Pas de synchronisation bancaire (Open Banking), pas d'autres banques que CIC et Revolut.
- Un ré-import ne crée ni doublon d'opération, ni doublon de budget, ni doublon de ligne de salaire.

## Contraintes
- Réutiliser : `planImport` (dédoublonnage, virements internes, règles), `learnRule`, `createBudget`, `setBudgetPeriod`,
  `addItem`, `checkPeriod` (non-chevauchement). Un budget ne crée jamais d'opérations (règle existante, inchangée).
- Les lecteurs (OFX, CSV, PDF) produisent tous des `OfxStatement[]` : `planImport` ne change pas.
- Versions exactes dans `package.json` (convention du projet). Tests Vitest ; fixtures anonymisées.

## Approches considérées
- **A (retenue)** — import direct, comptes inconnus demandés avant, résumé après. Rapide ; les erreurs de catégorie se
  corrigent ensuite (`learnRule` classe aussi les opérations semblables).
- B — aperçu puis validation : plus sûr au 1er import, ~2× plus de travail (écran + état « en attente »). Écartée : le
  ré-import est sans doublon.
- C — A + classement IA des libellés inconnus : moins de tri manuel, mais les libellés partent chez un fournisseur
  externe. Ajout possible plus tard sans refonte.

## Design

### 1. Comptes
Table `BankAccount` : `householdId`, `number` (le `bankAccount` des opérations, unique par foyer), `label`, `kind`
(`CURRENT` | `SAVINGS`), `ownerId` (`User?` ; null = joint), `createdAt`. `Transaction.bankAccount` reste un texte.
- Propriétaire = personne : `paidById` = elle, `shared = false`. Joint : `paidById` = qui importe, `shared = true`.
- Revolut n'a pas d'IBAN dans ses CSV : numéros fixes `REVOLUT-COURANT` et `REVOLUT-EPARGNE`.
  ponytail : un seul profil Revolut (courant + épargne) par foyer ; si un 2e profil apparaît, demander un nom de compte
  par fichier.

### 2. Envoi de plusieurs fichiers
`<input multiple accept=".ofx,.qfx,.csv">`, plafonds : 10 fichiers, 5 Mo chacun. Lecteur choisi par le contenu
(en-tête du CSV), pas seulement l'extension. Un seul appel à `planImport` pour tous les fichiers : les virements
perso ↔ joint ↔ Revolut sont appariés entre fichiers. Comptes inconnus : rien n'est importé, la liste revient, le
formulaire (fichiers toujours sélectionnés) demande le propriétaire de chacun ; au second envoi, comptes créés puis
import. Le propriétaire doit être membre du foyer.

### 3. Revolut (CSV réels examinés)
- **Compte courant** (`Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde`) :
  - `Produit` = « Valeur actuelle » → `REVOLUT-COURANT` ; « Dépôt » → `REVOLUT-EPARGNE` (le même fichier contient la
    poche d'épargne). Noms anglais (Current / Savings) reconnus aussi.
  - Seules les lignes `TERMINÉ` (pas `RENVOYÉ`, en attente, annulé) et en EUR. Montant net = `Montant − Frais`
    (vérifié : intérêt 0,06 − frais 0,02 = 0,04, égal au relevé d'épargne). Date = `Date de début`.
  - Identifiant : date-heure + montant + description (+ rang si identiques).
  - Les types `Virement` et `Ajout de fonds` (« Recharge via Open Banking », « À EUR Compte d'épargne ») sont
    marqués virement : ils s'apparient avec le débit CIC ou avec l'autre poche et sont écartés. Ce sont des
    transferts, ni dépense ni revenu.
- **Relevé d'épargne** (`Date,Description,Intérêts bruts,Argent entrant,Argent sortant,Solde`) : dates « 30 oct. 2026 »,
  montants « 1 450,00€ », entités HTML (`&#39;`) à décoder → compte `REVOLUT-EPARGNE`. Il recoupe les lignes « Dépôt »
  du CSV courant : pour que charger les deux ne crée pas de doublons, sur ce compte l'identifiant est jour + montant net
  + rang.
- Description décodée (`&#39;`). Intérêts quotidiens : revenu classé « Revenus » par une règle par défaut
  (« INTERETS NETS VERSES »), sur un compte d'épargne donc sans effet sur les budgets.
- **PDF : reporté.** Aucun exemple fourni ; un lecteur écrit à l'aveugle serait fragile. Ajout dès qu'un vrai PDF
  Revolut est fourni (même `OfxStatement[]` en sortie, bibliothèque d'extraction de texte côté serveur).

### 4. Salaire → budget : `syncSalaryBudgets(householdId)`, idempotente
- Salaire = rentrée sur un compte `CURRENT`, classée « Revenus », dont le libellé contient SALAIRE / PAIE / NET A PAYER
  **ou** dont la règle de marchand a été apprise par l'utilisateur (`learnRule`). Les autres revenus par défaut
  (CAF, remboursement CPAM…) n'ouvrent pas de budget. Salaires de moins de 12 mois seulement.
- Elle lit les salaires en base (pas seulement le dernier import) : elle tourne à la fin de chaque import **et** quand
  l'utilisateur classe une opération en « Revenus » (cas d'un libellé de salaire que la règle par défaut ne reconnaît pas).
- Salaires triés par date. Le premier ouvre un cycle `[date, même jour du mois suivant − 1]`. Un salaire d'un autre
  compte tombant dans ce cycle s'y ajoute. Un salaire d'un compte déjà présent ouvre le cycle suivant ; le précédent est
  fermé la veille (`setBudgetPeriod`).
- Création : `createBudget` (lignes reprises selon le réglage du foyer) + une ligne de revenu par salaire (libellé = nom
  du compte, montant = salaire). `BudgetItem.bankAccount` (nouvelle colonne) marque ces lignes : ligne déjà présente
  pour ce compte dans ce budget = rien à faire.
- Seuls les budgets brouillon sont complétés. Chevauchement (`checkPeriod` refuse) ou budget validé : rien n'est
  modifié, le résumé le dit. Plusieurs cycles trouvés : un brouillon par cycle, du plus ancien au plus récent.

### 5. Résumé
Le message de retour existant est étendu : comptes créés, ajoutées / doublons / virements internes, devises ignorées,
salaires détectés, budgets créés / complétés / non touchés (avec la raison), nombre d'opérations sans catégorie avec
lien vers leur liste.

## Laissé au réalisateur
Textes FR/AR dans `src/lib/i18n`, choix de la bibliothèque PDF, forme exacte du résumé, migration SQL. Décisions déjà
prises ici par moi (à contredire si besoin) : plafonds 10 fichiers / 5 Mo, EUR seulement, cycle = un mois calendaire
glissant, joint = payé par l'importateur.

## Reste à fournir
Un PDF Revolut réel (anonymisé) pour le lecteur PDF ; les deux CSV sont déjà examinés.
