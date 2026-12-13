"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { P4_UI_COPY } from "@/config/site-copy";

export function ReviewJump({ children }: { children: ReactNode }) {
  const router = useRouter();
  const label = P4_UI_COPY.reviews;
  return (
    <form
      className="flex min-w-0 items-center gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const slug = new FormData(event.currentTarget).get("event");
        if (typeof slug === "string" && slug) router.push("/reviews/" + encodeURIComponent(slug));
      }}
    >
      <select
        required
        name="event"
        defaultValue=""
        aria-label={label.jumpLabel}
        className="h-11 min-w-0 max-w-[16rem] flex-1 cursor-pointer border-b border-[var(--border-control)] bg-[var(--bg-page)] px-2 font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]"
      >
        <option value="" disabled>
          {label.jumpLabel}
        </option>
        {children}
      </select>
      <button
        type="submit"
        className="ps-spine-action ps-tap-44 shrink-0 cursor-pointer border-0 bg-transparent"
      >
        {label.jumpAction}
        <span aria-hidden="true">↗</span>
      </button>
    </form>
  );
}
