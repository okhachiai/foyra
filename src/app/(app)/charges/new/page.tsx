import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { loadNewCharge } from "./data";

export default async function NewChargePage() {
  const { t, title, subtitle, form } = await loadNewCharge();
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/charges" className="text-[inherit] no-underline hover:underline">{t("Settings")} / {t("Recurring")}</Link>}
        title={title}
        subtitle={subtitle}
        actions={<Link href="/charges" className="button ghost"><Icon name="chevronLeft" className="size-4" />{t("Recurring")}</Link>}
      />
      <Card className="max-w-3xl">{form}</Card>
    </>
  );
}
