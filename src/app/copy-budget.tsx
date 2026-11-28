"use client";

import { useState } from "react";
import { exportBudgetPromptAction } from "./actions";
import { Icon } from "@/components/ui/icon";
import { useToast } from "@/components/ui/toaster";
import { useI18n } from "./i18n";

/** Copies the budget as a prompt for ChatGPT / Claude; shows the text to copy by hand if the browser refuses the clipboard. */
export function CopyBudgetPrompt({ budgetId }: { budgetId: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState("");

  async function copy() {
    setBusy(true);
    setManual("");
    const r = await exportBudgetPromptAction(budgetId).catch(() => ({ error: "Connection to the server was interrupted." }) as { text?: string; error?: string });
    setBusy(false);
    if (!r.text) return toast.error(r.error ?? "Export failed.");
    try {
      await navigator.clipboard.writeText(r.text);
      toast.success("Budget copied. Paste it into ChatGPT or Claude.");
    } catch {
      setManual(r.text);
    }
  }

  return (
    <div className="card mt-4 flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 min-w-0 flex-1 basis-64 text-sm text-muted">{t("Prefer another assistant? Copy this budget with instructions, paste it into ChatGPT or Claude and ask for a better allocation for the next budget.")}</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => void copy()}><Icon name="reports" className="size-4" />{busy ? t("Loading…") : t("Copy for ChatGPT / Claude")}</button>
      </div>
      {manual && <textarea readOnly rows={8} value={manual} aria-label={t("Copy for ChatGPT / Claude")} onFocus={(e) => e.currentTarget.select()} />}
    </div>
  );
}
