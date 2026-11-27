"use client";

import { useState, type ComponentProps } from "react";
import { useI18n } from "@/app/i18n";
import { Icon } from "./icon";

/** Password field with a show/hide toggle. Takes the props of <input> (Field injects aria-* into it). */
export function PasswordInput(props: Omit<ComponentProps<"input">, "type">) {
  const [shown, setShown] = useState(false);
  const { t } = useI18n();
  return (
    <div className="relative flex items-center">
      <input {...props} type={shown ? "text" : "password"} className="pe-11" />
      <button
        type="button"
        onClick={() => setShown(!shown)}
        aria-label={t(shown ? "Hide password" : "Show password")}
        aria-pressed={shown}
        className="absolute end-0.5 border-0 bg-transparent px-3 text-faint hover:bg-transparent hover:text-heading"
      >
        <Icon name={shown ? "eye" : "eyeOff"} className="size-4" />
      </button>
    </div>
  );
}
