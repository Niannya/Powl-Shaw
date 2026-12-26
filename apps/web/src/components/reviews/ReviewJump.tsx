"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

export function ReviewJump({ children }: { children: ReactNode }) {
  const router = useRouter();
  const label = useExtraCopy("p4").reviews;
  return (
    <form
      className="flex min-w-0 items-stretch gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const slug = new FormData(event.currentTarget).get("event");
        if (typeof slug === "string" && slug) router.push("/reviews/" + encodeURIComponent(slug));
      }}
    >
      <span className="ps-spine-action ps-review-select min-w-0 max-w-[16rem] flex-1">
        <select
          required
          name="event"
          defaultValue=""
          aria-label={label.jumpLabel}
          className="h-[44px] w-full min-w-0 cursor-pointer border-0 bg-[var(--bg-page)] px-1 tracking-[inherit] text-inherit"
        >
          <option value="" disabled>
            {label.jumpLabel}
          </option>
          {children}
        </select>
      </span>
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
