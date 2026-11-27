import type { Vars } from "./i18n";

/** One-shot message carried across a redirect (Server Action → next page) in a short-lived cookie. */
export const FLASH_COOKIE = "foyra_flash";
export type ToastType = "success" | "warning" | "error" | "info";
/** `text` is an English source string (translated by the client, see i18n.ts); `n` is a nonce so a message shows once. */
export type Flash = { type: ToastType; text: string; vars?: Vars; n?: string };

export function parseFlash(raw: string | undefined): Flash | null {
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as Flash;
    const ok = ["success", "warning", "error", "info"].includes(f?.type) && typeof f.text === "string";
    return ok ? { type: f.type, text: f.text.slice(0, 300), vars: f.vars, n: typeof f.n === "string" ? f.n : undefined } : null;
  } catch {
    return null;
  }
}
