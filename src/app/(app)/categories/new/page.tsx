import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { loadNewCategory, type NewCategoryQuery } from "./data";

export default async function NewCategoryPage({ searchParams }: { searchParams: Promise<NewCategoryQuery> }) {
  const { t, title, subtitle, backHref, form } = await loadNewCategory(await searchParams);
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/categories" className="text-[inherit] no-underline hover:underline">{t("Settings")} / {t("Categories")}</Link>}
        title={title}
        subtitle={subtitle}
        actions={<Link href={backHref} className="button ghost"><Icon name="chevronLeft" className="size-4" />{t("Back")}</Link>}
      />
      <Card className="max-w-3xl">{form}</Card>
    </>
  );
}
