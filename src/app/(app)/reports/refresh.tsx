"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toaster";

/** Refresh persisted job state; generation continues independently of this page. Toast when the shown report settles. */
export function ReportRefresh({ active, status }: { active: boolean; status?: string }) {
  const router = useRouter();
  const toast = useToast();
  const was = useRef(active);
  useEffect(() => {
    if (was.current && !active) {
      if (status === "READY") toast.success("Your report is ready.");
      else if (status === "ERROR") toast.error("The report could not be generated. See the details on the page.");
    }
    was.current = active;
  }, [active, status, toast]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 4000);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
