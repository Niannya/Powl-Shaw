"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useExtraCopy } from "@/lib/ui/site-copy-context";
import { useClientPathname } from "@/lib/ui/client-pathname";
import type { PastCategoryNode } from "@/server/queries/time-machine";
import { TimeMachineReturnButton } from "./TimeMachineReturnButton";

export interface RetroHeaderNavProps {
  readonly mainEditions: readonly PastCategoryNode[];
  readonly specialEvents: readonly PastCategoryNode[];
  readonly uncategorizedNode: PastCategoryNode;
}

export function RetroHeaderNav({
  mainEditions,
  specialEvents,
  uncategorizedNode,
}: Readonly<RetroHeaderNavProps>) {
  const pathname = useClientPathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<"main" | "special" | null>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const openMenuTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || (!openMenu && !mobileOpen)) return;
      const trigger = openMenu ? openMenuTriggerRef.current : mobileTriggerRef.current;
      if (trigger?.parentElement?.contains(document.activeElement)) {
        trigger.focus();
      }
      if (openMenu) setOpenMenu(null);
      else setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, openMenu]);

  const closeAll = () => {
    setOpenMenu(null);
    setMobileOpen(false);
  };

  const tmCopy = useExtraCopy("timeMachine");
  const navCopy = tmCopy.nav;
  const siteCopy = tmCopy.site;

  return (
    <header className="wp-masthead">
      <div className="wp-container wp-masthead-top">
        <div className="wp-brand">
          <p className="wp-site-title">
            <Link href="/past" onClick={closeAll}>
              {siteCopy.title}
            </Link>
          </p>
          <p className="wp-site-tagline">{siteCopy.tagline}</p>
        </div>

        <TimeMachineReturnButton />
      </div>

      <nav aria-label={navCopy.ariaLabel} className="wp-nav-bar">
        <div className="wp-container wp-nav-inner">
          <button
            ref={mobileTriggerRef}
            type="button"
            aria-expanded={mobileOpen}
            aria-controls="wp-primary-nav-list"
            onClick={() => {
              setOpenMenu(null);
              setMobileOpen((prev) => !prev);
            }}
            className="wp-mobile-menu-btn"
          >
            <span aria-hidden="true">{mobileOpen ? "✕" : "☰"}</span>
            <span>{mobileOpen ? navCopy.mobileMenuClose : navCopy.mobileMenuToggle}</span>
          </button>

          <ul
            id="wp-primary-nav-list"
            data-open={mobileOpen ? "true" : "false"}
            className="wp-nav-list"
          >
            <li className="wp-nav-item">
              <Link
                href="/past"
                aria-current={pathname === "/past" ? "page" : undefined}
                onClick={closeAll}
                className="wp-nav-link"
              >
                {navCopy.home}
              </Link>
            </li>

            {mainEditions.length > 0 ? (
              <li
                className="wp-nav-item"
                onMouseEnter={() => setOpenMenu("main")}
                onMouseLeave={() => setOpenMenu(null)}
              >
                <button
                  ref={openMenu === "main" ? openMenuTriggerRef : null}
                  type="button"
                  aria-expanded={openMenu === "main"}
                  onClick={() => setOpenMenu((prev) => (prev === "main" ? null : "main"))}
                  className="wp-nav-trigger"
                >
                  <span>{navCopy.mainEditions}</span>
                  <span aria-hidden="true">▾</span>
                </button>
                {openMenu === "main" ? (
                  <ul className="wp-nav-dropdown">
                    {mainEditions.map((edition) => (
                      <li key={edition.slug}>
                        <Link href={edition.href} onClick={closeAll}>
                          <span>{edition.name}</span>
                          <span className="wp-nav-count">({edition.count})</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ) : null}

            {specialEvents.length > 0 ? (
              <li
                className="wp-nav-item"
                onMouseEnter={() => setOpenMenu("special")}
                onMouseLeave={() => setOpenMenu(null)}
              >
                <button
                  ref={openMenu === "special" ? openMenuTriggerRef : null}
                  type="button"
                  aria-expanded={openMenu === "special"}
                  onClick={() => setOpenMenu((prev) => (prev === "special" ? null : "special"))}
                  className="wp-nav-trigger"
                >
                  <span>{navCopy.specialEvents}</span>
                  <span aria-hidden="true">▾</span>
                </button>
                {openMenu === "special" ? (
                  <ul className="wp-nav-dropdown">
                    {specialEvents.map((ev) => (
                      <li key={ev.slug}>
                        <Link href={ev.href} onClick={closeAll}>
                          <span>{ev.name}</span>
                          <span className="wp-nav-count">({ev.count})</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ) : null}

            <li className="wp-nav-item">
              <Link
                href={uncategorizedNode.href}
                aria-current={pathname === uncategorizedNode.href ? "page" : undefined}
                onClick={closeAll}
                className="wp-nav-link"
              >
                {navCopy.uncategorized}
              </Link>
            </li>

            <li className="wp-nav-item">
              <Link
                href="/past/privacy-policy"
                aria-current={pathname === "/past/privacy-policy" ? "page" : undefined}
                onClick={closeAll}
                className="wp-nav-link"
              >
                {navCopy.privacyPolicy}
              </Link>
            </li>
          </ul>
        </div>
      </nav>
    </header>
  );
}
