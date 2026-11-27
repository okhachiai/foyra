import { FormModal } from "@/components/ui/form-modal";
import { loadNewLoan } from "../../../loans/new/data";

export default async function NewLoanModal() {
  const { title, subtitle, form } = await loadNewLoan();
  return <FormModal title={title} subtitle={subtitle}>{form}</FormModal>;
}
