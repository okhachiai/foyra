import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { loadNewTransaction, type NewTransactionQuery } from "./data";

export default async function NewTransactionPage({ searchParams }: { searchParams: Promise<NewTransactionQuery> }) {
  const { t, title, subtitle, backHref, form } = await loadNewTransaction(await searchParams);
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/transactions" className="text-[inherit] no-underline hover:underline">{t("Transactions")}</Link>}
        title={title}
        subtitle={subtitle}
        actions={<Link href={backHref} className="button ghost"><Icon name="chevronLeft" className="size-4" />{t("Back")}</Link>}
      />
      <Card className="max-w-3xl">{form}</Card>
    </>
  );
}
