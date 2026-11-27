import { FormModal } from "@/components/ui/form-modal";
import { loadNewTransaction, type NewTransactionQuery } from "../../../transactions/new/data";

export default async function NewTransactionModal({ searchParams }: { searchParams: Promise<NewTransactionQuery> }) {
  const { title, subtitle, form } = await loadNewTransaction(await searchParams);
  return <FormModal title={title} subtitle={subtitle}>{form}</FormModal>;
}
