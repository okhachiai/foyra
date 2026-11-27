import { FormModal } from "@/components/ui/form-modal";
import { loadNewCharge } from "../../../charges/new/data";

export default async function NewChargeModal() {
  const { title, subtitle, form } = await loadNewCharge();
  return <FormModal title={title} subtitle={subtitle}>{form}</FormModal>;
}
