"use client";

import { useFormState } from "@/app/form";
import { useI18n } from "@/app/i18n";

/** One owner choice per account the server did not know yet (appears after the first send; the files stay selected). */
export function OwnerFields({ members }: { members: { id: string; name: string }[] }) {
  const { accounts } = useFormState();
  const { t } = useI18n();
  if (!accounts?.length) return null;
  return (
    <div className="grid basis-full gap-2">
      {accounts.map((a) => (
        <label key={a.number} className="flex flex-wrap items-center gap-3 text-sm">
          <span className="min-w-0 flex-1 basis-56">{t("Owner of account {number}", { number: a.number })}</span>
          <select name={`owner:${a.number}`} required defaultValue="" className="sm:w-64">
            <option value="" disabled>—</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            <option value="joint">{t("Joint account")}</option>
          </select>
        </label>
      ))}
    </div>
  );
}
