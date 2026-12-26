"use client";

import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";

export interface SalonHtmlProseProps {
  readonly html: string;
  readonly className?: string;
  readonly readingProse?: boolean;
}

function toggleHeimu(node: HTMLElement): void {
  const revealed = node.getAttribute("data-revealed") === "true";
  const next = revealed ? "false" : "true";
  node.setAttribute("data-revealed", next);
  node.setAttribute("aria-pressed", next);
}

/**
 * Renders sanitized Salon HTML with accessible keyboard & pointer `.ps-block-heimu` spoiler toggle (`02 §3.3`, `08 §3.2`).
 */
export function SalonHtmlProse({
  html,
  className = "",
  readingProse = false,
}: Readonly<SalonHtmlProseProps>) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    container.querySelectorAll<HTMLElement>(".ps-block-heimu").forEach((node) => {
      if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "0");
      if (!node.hasAttribute("role")) node.setAttribute("role", "button");
      if (!node.hasAttribute("aria-pressed")) node.setAttribute("aria-pressed", "false");
    });
  }, [html]);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) toggleHeimu(heimu);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const heimu = target?.closest<HTMLElement>(".ps-block-heimu");
    if (heimu) {
      event.preventDefault();
      toggleHeimu(heimu);
    }
  };

  return (
    <div
      ref={ref}
      data-reading-prose={readingProse ? "true" : undefined}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={className}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
