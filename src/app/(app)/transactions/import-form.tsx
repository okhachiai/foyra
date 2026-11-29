import { importBankAction } from "@/app/actions";
import { ActionForm } from "@/app/form";
import { getI18n } from "@/lib/i18n-server";

/** Bank statement import (OFX): re-importing an overlapping file never duplicates operations. */
export async function ImportForm() {
  const { t } = await getI18n();
  return (
    <ActionForm action={importBankAction} className="flex flex-wrap items-center gap-3" pendingNotice={t("Importing…")}>
      <label className="min-w-0 flex-1 basis-56">
        <span className="sr-only">{t("Bank statement (.ofx)")}</span>
        <input type="file" name="file" accept=".ofx,.qfx" required className="cursor-pointer py-2 text-sm text-muted file:me-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-raised file:px-3 file:py-1 file:text-sm file:text-heading" />
      </label>
      <button type="submit" className="secondary">{t("Import")}</button>
      <p className="m-0 basis-full text-label text-faint">{t("Export the OFX file from your bank (all accounts). Operations already imported are ignored.")}</p>
    </ActionForm>
  );
}
