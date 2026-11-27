import { FormModal } from "@/components/ui/form-modal";
import { loadNewCategory, type NewCategoryQuery } from "../../../categories/new/data";

export default async function NewCategoryModal({ searchParams }: { searchParams: Promise<NewCategoryQuery> }) {
  const { title, subtitle, form } = await loadNewCategory(await searchParams);
  return <FormModal title={title} subtitle={subtitle}>{form}</FormModal>;
}
