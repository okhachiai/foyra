"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { useI18n } from "@/app/i18n";

/* Motion: the sheet grows out of the button that opened it and shrinks back into it (macOS window style). */
const OPEN = { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
const CLOSE = { duration: 300, easing: "cubic-bezier(0.5, 0, 0.75, 0)" };

/** Last link/button clicked outside a dialog: where the next modal comes from (and returns to). */
let origin: { el: Element; rect: DOMRect; at: number } | null = null;
const trigger = () => (origin && Date.now() - origin.at < 10_000 ? origin : null);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Mount once in the app shell: remembers the trigger of the next modal. */
export function ModalOrigin() {
  useEffect(() => {
    const on = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.("a[href], button");
      if (el && !el.closest("dialog")) origin = { el, rect: el.getBoundingClientRect(), at: Date.now() };
    };
    document.addEventListener("click", on, true);
    return () => document.removeEventListener("click", on, true);
  }, []);
  return null;
}

/** Transform that puts a box of size `box` over `target` (the trigger): centered on it, scaled down. */
function collapsed(target: DOMRect | null, box: DOMRect) {
  if (!target) return "scale(0.96)";
  const s = Math.min(Math.max(target.width / box.width, 0.08), 0.5);
  const dx = target.left + target.width / 2 - (box.left + box.width / 2);
  const dy = target.top + target.height / 2 - (box.top + box.height / 2);
  return `translate(${dx}px, ${dy}px) scale(${s})`;
}

/** Where the modal flies back to: the trigger as it is now, else where it was. */
const target = () => { const o = trigger(); return o ? (o.el.isConnected ? o.el.getBoundingClientRect() : o.rect) : null; };

/**
 * Creation form in a native <dialog> (Escape, trapped focus, backdrop click), bottom-aligned sheet on phones.
 * Opens from the trigger button and returns to it on close; after a save (the page changes under us) a
 * clone of the sheet flies back to the trigger. Closing goes back in history (intercepted route) or rewrites
 * the URL to `closeHref` without a server round trip (page-driven modal: give it a fresh `key` per render so it reopens).
 */
export function FormModal({ title, subtitle, closeHref, children }: { title: string; subtitle?: ReactNode; closeHref?: string; children: ReactNode }) {
  const router = useRouter();
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const closing = useRef(false);
  const saved = useRef(false);
  const box = useRef<DOMRect | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();
    box.current = d.getBoundingClientRect();
    if (reduced()) return;
    const o = trigger();
    d.animate(
      [{ transform: collapsed(o?.rect ?? null, box.current), opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: "none", opacity: 1 }],
      o ? OPEN : { duration: 200, easing: OPEN.easing },
    );
  }, []);

  /** Animated close: back into the trigger, then the native close. */
  const requestClose = () => {
    const d = ref.current;
    if (!d || closing.current) return;
    closing.current = true;
    if (reduced()) return d.close();
    d.setAttribute("data-closing", "");
    const end = collapsed(target(), d.getBoundingClientRect());
    d.animate([{ transform: "none", opacity: 1 }, { opacity: 1, offset: 0.55 }, { transform: end, opacity: 0 }], { ...CLOSE, fill: "forwards" })
      .finished.then(() => d.close(), () => d.close());
  };

  // Saved: the server redirect removes the sheet at once. Fly a clone back to the trigger instead.
  useLayoutEffect(() => {
    const d = ref.current;
    return () => {
      if (!d || !saved.current || closing.current || !box.current || reduced()) return;
      const b = box.current;
      const ghost = d.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, { position: "fixed", margin: "0", inset: "auto", left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, zIndex: "2147483000", pointerEvents: "none" });
      ghost.setAttribute("aria-hidden", "true");
      const scrim = document.createElement("div");
      Object.assign(scrim.style, { position: "fixed", inset: "0", background: "var(--scrim)", zIndex: "2147482999", pointerEvents: "none" });
      document.body.append(scrim, ghost);
      scrim.animate([{ opacity: 1 }, { opacity: 0 }], { ...CLOSE, fill: "forwards" });
      ghost.animate([{ transform: "none", opacity: 1 }, { opacity: 1, offset: 0.55 }, { transform: collapsed(target(), b), opacity: 0 }], { ...CLOSE, fill: "forwards" })
        .finished.finally(() => { ghost.remove(); scrim.remove(); });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="confirm sheet"
      aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClose={() => {
        // Page-driven modal: only rewrite the URL (Next syncs it): a router navigation would re-render the page and flash its loading skeleton.
        if (closeHref) window.history.replaceState(null, "", closeHref);
        else router.back();
      }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
      onSubmit={() => { saved.current = true; }}
    >
      <div className="sheet-head">
        <div>
          <h2 id={id}>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <button type="button" className="ghost min-h-9 w-9 px-0" aria-label={t("Close")} onClick={requestClose}><Icon name="close" className="size-4" /></button>
      </div>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}
