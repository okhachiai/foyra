import { importBankAction } from "@/app/actions";
import { ActionForm } from "@/app/form";
import { getI18n } from "@/lib/i18n-server";
import { OwnerFields } from "./owner-fields";
import { StatementPicker } from "./statement-picker";

/** The <fieldset> that ActionForm wraps its children in carries the layout: reset its border and lay the controls out on one wrapping row (same pattern as the budget import). */
const ROW = "[&_fieldset]:m-0 [&_fieldset]:flex [&_fieldset]:min-w-0 [&_fieldset]:flex-wrap [&_fieldset]:items-center [&_fieldset]:gap-3 [&_fieldset]:border-0 [&_fieldset]:p-0";

/** Bank statement import (OFX, Revolut CSV; several files): re-importing overlapping files never duplicates operations. */
export async function ImportForm({ members }: { members: { id: string; name: string }[] }) {
  const { t } = await getI18n();
  return (
    <ActionForm action={importBankAction} className={ROW} pendingNotice={t("Importing…")}>
      {/* New key on each server render: the list of chosen files empties once an import went through. */}
      <StatementPicker key={crypto.randomUUID()} />
      <OwnerFields members={members} />
      <button type="submit" className="secondary">{t("Import")}</button>
      <p className="m-0 basis-full text-label text-faint">{t("Export the OFX file from your bank (all accounts) or the CSV from Revolut; you can pick several files. Operations already imported are ignored.")}</p>
    </ActionForm>
  );
}
