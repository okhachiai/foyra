import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getI18n } from "@/lib/i18n-server";
import { CategoryForm, KIND_LABELS } from "../category-form";

export type NewCategoryQuery = { kind?: string; parent?: string };

/** New category or subcategory, shared by the full page and the modal. */
export async function loadNewCategory({ kind, parent: parentId }: NewCategoryQuery) {
  const user = await requireAdmin();
  const { t } = await getI18n();
  const parent = parentId
    ? await prisma.category.findFirst({ where: { id: parentId, householdId: user.householdId, parentId: null, archivedAt: null } })
    : null;
  if (parentId && !parent) notFound();
  if (!parent && kind !== "INCOME" && kind !== "EXPENSE") notFound();
  return {
    t,
    title: t(parent ? "New subcategory" : "New category"),
    subtitle: parent ? `${t(KIND_LABELS[parent.kind])} › ${parent.name}` : t(KIND_LABELS[kind as "INCOME" | "EXPENSE"]),
    backHref: parent ? `/categories/${parent.id}` : "/categories",
    form: parent ? <CategoryForm kind={parent.kind} parentId={parent.id} /> : <CategoryForm kind={kind as "INCOME" | "EXPENSE"} />,
  };
}
