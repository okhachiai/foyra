import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { loadNewLoan } from "./data";

export default async function NewLoanPage() {
  const { t, title, subtitle, form } = await loadNewLoan();
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/loans" className="text-[inherit] no-underline hover:underline">{t("Loans")}</Link>}
        title={title}
        subtitle={subtitle}
        actions={<Link href="/loans" className="button ghost"><Icon name="chevronLeft" className="size-4" />{t("Loans")}</Link>}
      />
      <Card className="max-w-3xl">{form}</Card>
    </>
  );
}
