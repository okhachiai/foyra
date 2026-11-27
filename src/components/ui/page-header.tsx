import type { ReactNode } from "react";

/**
 * En-tête de page : titre (h1), sous-titre ; actions alignées à droite, sous le titre sur mobile.
 * `eyebrow` : un élément (lien de retour des pages de détail) s'affiche au-dessus du titre ; un simple texte est ignoré,
 * le fil d'Ariane de la barre du haut dit déjà où l'on est.
 */
export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow && typeof eyebrow === "object" && <p className="page-back">{eyebrow}</p>}
        <h1>{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}
