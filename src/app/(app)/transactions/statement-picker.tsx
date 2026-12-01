"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/app/i18n";
import { Icon } from "@/components/ui/icon";

const ACCEPT = ["ofx", "qfx", "csv"];
const MAX_FILES = 10;
const MAX_BYTES = 5_000_000; // same limits as the server (lib/bank/read.ts)

type Item = { id: string; file: File; error?: string };
const idOf = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
const extOf = (name: string) => name.split(".").pop()!.toLowerCase();

/**
 * Drop zone + list of the chosen statements, with the problems shown per file. The real <input name="file"> stays the source
 * of the form data: its `files` are rewritten from the list (valid files only) after every change, so removing one really removes it.
 */
export function StatementPicker() {
  const { t, intl } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);

  useEffect(() => {
    if (!input.current) return;
    const dt = new DataTransfer();
    for (const i of items) if (!i.error) dt.items.add(i.file);
    input.current.files = dt.files;
  }, [items]);

  const add = (list: FileList | null) => {
    if (!list?.length) return;
    setItems((prev) => {
      const known = new Set(prev.map((i) => i.id));
      let valid = prev.filter((i) => !i.error).length;
      const next = [...prev];
      for (const file of Array.from(list)) {
        const id = idOf(file);
        if (known.has(id)) continue;
        known.add(id);
        const error = !ACCEPT.includes(extOf(file.name)) ? "Unsupported format (OFX, QFX or CSV expected)"
          : file.size > MAX_BYTES ? "Too large (5 MB maximum)"
          : valid >= MAX_FILES ? "Too many files (10 maximum)" : undefined;
        if (!error) valid++;
        next.push({ id, file, error });
      }
      return next;
    });
  };

  const number = new Intl.NumberFormat(intl, { maximumFractionDigits: 1 });
  const size = (n: number) => (n >= 1e6 ? t("{n} MB", { n: number.format(n / 1e6) }) : t("{n} KB", { n: number.format(Math.max(1, Math.round(n / 1e3))) }));
  const ready = items.filter((i) => !i.error).length;

  return (
    <div className="grid basis-full gap-3">
      <label
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        className={`flex cursor-pointer flex-col items-center gap-2 rounded-[var(--r-lg)] border border-dashed px-5 py-6 text-center transition-colors has-[:focus-visible]:shadow-[0_0_0_3px_var(--ring)] ${over ? "border-accent bg-accent-tint" : "border-border bg-panel hover:border-accent"}`}
      >
        <span className="grid size-11 place-items-center rounded-[var(--r-md)] border border-border bg-raised text-heading"><Icon name="upload" className="size-5" /></span>
        <span className="text-body text-heading"><span className="font-semibold text-accent-ink">{t("Click to choose")}</span> {t("or drag and drop")}</span>
        <span className="text-label text-muted">{t("OFX, QFX or CSV · 10 files maximum · 5 MB each")}</span>
        <input ref={input} type="file" name="file" multiple accept=".ofx,.qfx,.csv" aria-label={t("Bank statements (.ofx, .csv)")} className="sr-only" onChange={(e) => add(e.target.files)} />
      </label>

      {items.length > 0 && (
        <div className="grid gap-2" aria-live="polite">
          <p className="m-0 text-label text-muted">{t("Files ready: {n}", { n: ready })}</p>
          <ul className="m-0 grid list-none gap-2 p-0">
            {items.map((i) => (
              <li key={i.id} className={`flex items-center gap-3 rounded-[var(--r-lg)] border bg-panel p-3 ${i.error ? "border-neg" : "border-border"}`}>
                <span className={`grid size-11 shrink-0 place-items-center rounded-[var(--r-md)] text-micro font-bold ${i.error ? "bg-raised text-muted" : "bg-accent-tint text-accent-ink"}`}>{extOf(i.file.name).slice(0, 3).toUpperCase()}</span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-body font-semibold text-heading">{i.file.name}</span>
                  <span className="flex flex-wrap items-center gap-x-2 text-label text-muted">
                    <span>{size(i.file.size)}</span>
                    {i.error
                      ? <span className="inline-flex items-center gap-1 text-neg"><Icon name="alert" className="size-4" />{t(i.error)}</span>
                      : <span className="inline-flex items-center gap-1 text-accent-ink"><Icon name="check" className="size-4" />{t("Ready")}</span>}
                  </span>
                </span>
                <button type="button" className="ghost shrink-0" aria-label={t("Remove {name}", { name: i.file.name })} onClick={() => setItems((p) => p.filter((x) => x.id !== i.id))}>
                  <Icon name="trash" className="size-5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
