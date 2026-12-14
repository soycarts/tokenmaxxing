"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button that shows something is happening. With a server action, `useFormStatus`
 * reports the pending state cleanly and resets the moment the action completes. With a plain
 * POST form (`plainPost`, e.g. sign-in or sign-out), the click flips a local flag on the next
 * macrotask until navigation lands.
 *
 * In a form with several submit buttons, give each a `name`/`value`: only the one that was
 * pressed shows the pending state (the submission's form data names its submitter).
 */
export function SubmitButton({
  children,
  pendingLabel = "Working…",
  className,
  name,
  value,
  formNoValidate,
  plainPost = false,
  "aria-label": ariaLabel,
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  className: string;
  name?: string;
  value?: string;
  /** Submit without the browser's field validation (add/remove row buttons). */
  formNoValidate?: boolean;
  /** Set for plain non-action POST forms (e.g. /auth/signin, /auth/signout) where useFormStatus does not fire. */
  plainPost?: boolean;
  "aria-label"?: string;
}) {
  const { pending, data } = useFormStatus();
  const [clicked, setClicked] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setClicked(false);
    };
    if (plainPost) window.addEventListener("pageshow", onPageShow);
    return () => {
      if (plainPost) window.removeEventListener("pageshow", onPageShow);
      for (const id of timers.current) window.clearTimeout(id);
    };
  }, [plainPost]);

  const mine = !name || !data || data.get(name) === value;
  const busy = (pending && mine) || clicked;

  return (
    <button
      type="submit"
      name={name}
      value={value}
      formNoValidate={formNoValidate}
      aria-label={ariaLabel}
      className={className}
      disabled={busy}
      aria-busy={busy}
      onClick={
        plainPost
          ? (e) => {
              const form = e.currentTarget.form;
              if (form && !formNoValidate && !form.checkValidity()) return;
              // Defer: disabling a submit button during click cancels a plain POST submission.
              for (const id of timers.current) window.clearTimeout(id);
              timers.current = [
                window.setTimeout(() => setClicked(true), 0),
                window.setTimeout(() => setClicked(false), 8000),
              ];
            }
          : undefined
      }
    >
      {busy ? (
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
          {pendingLabel}
        </span>
      ) : (
        children
      )}
    </button>
  );
}
