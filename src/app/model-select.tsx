"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { listModelsAction } from "./actions";
import { useI18n } from "./i18n";

/** Model dropdown filled from the provider with the typed (or saved) API key; reloads when the key field changes. */
export function ModelSelect({ provider, keyField, name, defaultValue, fallback, hasSavedKey }: { provider: "CLAUDE" | "GEMINI"; keyField: string; name: string; defaultValue: string; fallback: string; hasSavedKey: boolean }) {
  const { t } = useI18n();
  const ref = useRef<HTMLSelectElement>(null);
  const [models, setModels] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const key = (ref.current?.form?.elements.namedItem(keyField) as HTMLInputElement | null)?.value ?? "";
    setLoading(true);
    const r = await listModelsAction(provider, key).catch(() => ({ error: "Connection to the server was interrupted." }) as { models?: string[]; error?: string });
    setLoading(false);
    setError(r.error ?? "");
    if (r.models) setModels(r.models);
  }, [provider, keyField]);

  useEffect(() => {
    if (hasSavedKey) void load();
    const input = ref.current?.form?.elements.namedItem(keyField) as HTMLInputElement | null;
    const onChange = () => void load();
    input?.addEventListener("change", onChange);
    return () => input?.removeEventListener("change", onChange);
  }, [hasSavedKey, keyField, load]);

  const options = defaultValue && !models.includes(defaultValue) ? [defaultValue, ...models] : models;
  return (
    <>
      <select ref={ref} name={name} defaultValue={defaultValue} aria-busy={loading}>
        <option value="">{t("Default ({model})", { model: fallback })}</option>
        {options.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <button type="button" className="secondary" onClick={() => void load()}>{loading ? t("Loading…") : t("Load models")}</button>
      {error && <small className="error" role="alert">{t(error)}</small>}
    </>
  );
}
