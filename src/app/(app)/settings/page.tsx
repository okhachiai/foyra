import { requireUser } from "@/lib/auth";
import { Card, SectionHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { createApiTokenAction, resetDataAction, revokeApiTokenAction, updateHouseholdAction, updateProfileAction } from "@/app/actions";
import { ActionForm, Field } from "@/app/form";
import { SettingsNav } from "@/app/nav";
import { LanguageSwitch } from "@/components/ui/language-switch";
import { getI18n } from "@/lib/i18n-server";
import { dateFmt } from "@/lib/ledger";
import { listApiTokens } from "@/lib/mcp/tokens";
import { TokenReveal } from "./token-reveal";

const RESET_OPTIONS = [
  ["imported", "Imported transactions (bank statements)"], ["manual", "Transactions entered by hand"], ["savings", "Savings transactions"],
  ["budgets", "Budgets"], ["reports", "AI reports"], ["charges", "Fixed charges (without loans)"], ["loans", "Loans and their early repayments"],
  ["rules", "Learned categorisation rules"], ["accounts", "Bank accounts (owners asked again at the next import)"],
] as const;

export default async function SettingsPage() {
  const user = await requireUser();
  const { t, intl } = await getI18n();
  const admin = user.role === "ADMIN";
  const tokens = admin ? await listApiTokens(user.householdId) : [];
  const day = (d: Date) => dateFmt({ dateStyle: "medium" }, intl).format(d);

  return (
    <>
      <PageHeader eyebrow={t("Settings")} title={t("General")} subtitle={t("Your profile, language, the household and how monthly budgets are created.")} />
      <SettingsNav admin={admin} />

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <SectionHeader title={t("Profile")} subtitle={`${user.email} · ${t(admin ? "Administrator" : "Member")}`} />
          <ActionForm action={updateProfileAction}>
            <Field name="name" label={t("Display name")} hint={t("Visible to household members (paid by, split).")}>
              <input name="name" required maxLength={100} autoComplete="name" defaultValue={user.name} />
            </Field>
            <div className="form-actions"><button type="submit">{t("Save")}</button></div>
          </ActionForm>
        </Card>

        <Card>
          <SectionHeader title={t("Language")} subtitle={t("Interface language on this browser. English by default.")} />
          <LanguageSwitch />
        </Card>

        <Card>
          <SectionHeader title={t("Household and monthly budget")} subtitle={admin ? undefined : t("Read only: reserved for administrators.")} />
          <ActionForm action={updateHouseholdAction}>
            <fieldset disabled={!admin} className="contents">
              <Field name="householdName" label={t("Household name")}>
                <input name="householdName" required maxLength={100} defaultValue={user.household.name} />
              </Field>
              <Field name="currency" label={t("Currency")} hint={t("Set for the whole household.")}>
                <input name="currency" value={t("Euro (EUR)")} readOnly aria-readonly />
              </Field>
              <Field name="budgetSource" label={t("Creating a new monthly budget")} hint={t("Without a previous budget, the category templates are used. Budgets already created never change.")}>
                <select name="budgetSource" defaultValue={user.household.budgetSource}>
                  <option value="PREVIOUS">{t("Carry over the previous budget’s recurring lines")}</option>
                  <option value="TEMPLATES">{t("Start from the category templates")}</option>
                </select>
              </Field>
              {admin && <div className="form-actions"><button type="submit">{t("Save")}</button></div>}
            </fieldset>
          </ActionForm>
        </Card>
        {admin && (
          <Card className="danger-card lg:col-span-2">
            <SectionHeader title={t("Start over")} subtitle={t("Tick what to delete. Members, categories and the household are always kept.")} />
            <ActionForm action={resetDataAction} confirm={t("Delete the selected data? This cannot be undone.")}>
              <fieldset style={{ border: 0, padding: 0, display: "grid", gap: ".5rem" }}>
                {RESET_OPTIONS.map(([part, label]) => <label key={part} className="check"><input type="checkbox" name="part" value={part} />{t(label)}</label>)}
              </fieldset>
              <div className="form-actions"><button type="submit" className="danger">{t("Delete the selection")}</button></div>
            </ActionForm>
          </Card>
        )}
        {admin && (
          <Card className="lg:col-span-2">
            <SectionHeader title={t("AI access (MCP)")} subtitle={t("Let your own AI assistant (Claude Code, Claude Desktop…) sort operations and edit them. It acts as you, with an access key you can revoke.")} />
            <ActionForm action={createApiTokenAction}>
              <Field name="label" label={t("Name of this access")}>
                <input name="label" required maxLength={60} placeholder={t("e.g. Claude on my laptop")} />
              </Field>
              <div className="form-actions"><button type="submit">{t("Create access key")}</button></div>
              <TokenReveal />
            </ActionForm>
            {tokens.length === 0 ? (
              <p className="m-0 text-sm text-muted">{t("No access key yet.")}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {tokens.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0">
                      <strong>{k.label}</strong> <code dir="ltr">{k.prefix}…</code>
                      <span className="block text-label text-muted">
                        {k.revokedAt ? t("Revoked") : `${t("Created {date}", { date: day(k.createdAt) })} · ${k.lastUsedAt ? t("Last used {date}", { date: day(k.lastUsedAt) }) : t("Never used")}`}
                      </span>
                    </span>
                    {!k.revokedAt && (
                      <ActionForm action={revokeApiTokenAction} className="m-0" confirm={t("Revoke “{label}”? The AI client using it loses access immediately.", { label: k.label })}>
                        <input type="hidden" name="id" value={k.id} />
                        <button type="submit" className="secondary danger">{t("Revoke")}</button>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
