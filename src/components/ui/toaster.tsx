"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/app/i18n";
import { FLASH_COOKIE, type Flash, type ToastType } from "@/lib/flash";
import type { Vars } from "@/lib/i18n";

type Item = { id: number; type: ToastType; text: string; vars?: Vars; leaving?: boolean };
type Push = (type: ToastType, text: string, vars?: Vars) => void;
type Api = Record<ToastType, (text: string, vars?: Vars) => void>;

const MAX = 4; // oldest toast leaves when a fifth arrives
const EXIT_MS = 220; // keep in sync with toast-out in globals.css
const DURATION: Record<ToastType, number> = { success: 4000, info: 4500, warning: 7000, error: 9000 };
const NOOP: Api = { success() {}, info() {}, warning() {}, error() {} };

const Ctx = createContext<Api>(NOOP);

/** `toast.success("Saved.")`, `.warning`, `.error`, `.info`: texts are English source strings, translated on display. */
export const useToast = () => useContext(Ctx);

/**
 * Toast host. `flash` is the message left by a Server Action before its redirect (cookie read by the root layout):
 * shown once (nonce), then the cookie is cleared so a reload does not replay it.
 */
export function ToastProvider({ flash, children }: { flash: Flash | null; children: ReactNode }) {
  const { t } = useI18n();
  const [items, setItems] = useState<Item[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const lastFlash = useRef<string | undefined>(undefined);

  const close = useCallback((id: number) => {
    setItems((all) => all.map((i) => (i.id === id ? { ...i, leaving: true } : i)));
    setTimeout(() => setItems((all) => all.filter((i) => i.id !== id)), EXIT_MS);
  }, []);

  const push = useCallback<Push>((type, text, vars) => {
    setItems((all) => {
      const live = all.filter((i) => !i.leaving);
      // Same message already on screen: no stack of twins.
      if (live.some((i) => i.type === type && i.text === text)) return all;
      return [...live.slice(-(MAX - 1)), { id: ++seq.current, type, text, vars }];
    });
  }, []);

  useEffect(() => {
    if (!flash || (flash.n ?? flash.text) === lastFlash.current) return;
    lastFlash.current = flash.n ?? flash.text;
    push(flash.type, flash.text, flash.vars);
    document.cookie = `${FLASH_COOKIE}=; Max-Age=0; path=/; SameSite=Lax`;
  }, [flash, push]);

  // Top layer (popover): a modal <dialog> lives there too, so the toasts must be re-promoted above it on each new toast.
  const newest = items.at(-1)?.id;
  useEffect(() => {
    const el = host.current;
    if (!el?.showPopover) return;
    if (el.matches(":popover-open")) el.hidePopover();
    if (items.length) el.showPopover();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new toast (or an empty list) re-promotes
  }, [newest]);

  const api = useMemo<Api>(() => ({
    success: (t, v) => push("success", t, v), info: (t, v) => push("info", t, v),
    warning: (t, v) => push("warning", t, v), error: (t, v) => push("error", t, v),
  }), [push]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div ref={host} popover="manual" className="toasts" role="region" aria-label={t("Notifications")}>
        {items.map((i) => <ToastItem key={i.id} item={i} onClose={close} />)}
      </div>
    </Ctx.Provider>
  );
}

function ToastItem({ item, onClose }: { item: Item; onClose: (id: number) => void }) {
  const { t } = useI18n();
  const ms = DURATION[item.type];
  const left = useRef(ms), since = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = useCallback(() => {
    since.current = Date.now();
    timer.current = setTimeout(() => onClose(item.id), left.current);
  }, [item.id, onClose]);
  const pause = () => { clearTimeout(timer.current); left.current -= Date.now() - since.current; };
  useEffect(() => { start(); return () => clearTimeout(timer.current); }, [start]);

  const text = item.vars ? t(item.text, item.vars) : item.text.split("\n").map((l) => t(l)).join("\n");
  const urgent = item.type === "error" || item.type === "warning";
  return (
    <div
      className={`toast ${item.type}${item.leaving ? " leaving" : ""}`}
      role={urgent ? "alert" : "status"}
      onMouseEnter={pause} onMouseLeave={start} onFocus={pause} onBlur={start}
    >
      <span className="toast-icon" aria-hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          {item.type === "success" && <path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5" />}
          {item.type === "error" && <path pathLength="1" d="M6 6l12 12M18 6L6 18" />}
          {item.type === "warning" && <path d="M12 6.5v7M12 17.5h.01" />}
          {item.type === "info" && <path d="M12 11v6M12 7.5h.01" />}
        </svg>
      </span>
      <p className="toast-text">{text}</p>
      <button type="button" className="toast-close" aria-label={t("Dismiss")} onClick={() => onClose(item.id)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
      <span className="toast-bar" aria-hidden style={{ animationDuration: `${ms}ms` }} />
    </div>
  );
}
