"use client";

import { useState } from "react";
import { useFormState } from "@/app/form";
import { useI18n } from "@/app/i18n";

/** Shown once, right after the key is created: the server never gives it back. */
export function TokenReveal() {
  const { reveal } = useFormState();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  if (!reveal) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reveal.command);
      setCopied(true);
    } catch {} // clipboard refused: the text stays selectable
  };
  return (
    <div className="field" role="status">
      <span>{t("Copy this now: the key is shown only once.")}</span>
      <label>
        <span>{t("Command to connect Claude Code")}</span>
        <textarea readOnly rows={3} value={reveal.command} onFocus={(e) => e.currentTarget.select()} dir="ltr" className="font-mono text-xs" />
      </label>
      <div className="form-actions"><button type="button" className="secondary" onClick={copy}>{t(copied ? "Copied" : "Copy")}</button></div>
    </div>
  );
}
