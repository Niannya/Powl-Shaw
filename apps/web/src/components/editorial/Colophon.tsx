import Link from "next/link";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import type { EXTENDED_COPY_SOURCES } from "@/config/copy-atlas";
import { MOBILE_APP_COPY, P3_UI_COPY, SITE_COPY } from "@/config/site-copy";
import { AppDownloadIconTrigger } from "@/components/editorial/AppDownloadIconTrigger";
import { BrandMark } from "@/components/primitives/BrandMark";
import { Icon } from "@/components/primitives/Icon";

export interface ColophonProps {
  className?: string;
  colophonCopy?: SiteCopyCatalog["chrome"]["colophon"];
  p3ColophonCopy?: (typeof EXTENDED_COPY_SOURCES)["p3"]["colophon"];
  mobileAppCopy?: (typeof EXTENDED_COPY_SOURCES)["mobileApp"];
}

/*
 * Refactoring UI Constraint Brief (`09 §2.2`, `gilatod.art`-inspired two-tier editorial footer):
 * - Primary: Two-column asymmetric upper tier (`破晓写作组 · EST. 2017` + copyright; `联系方式` E-mail & QQ group)
 *   using whisper-paper recessed surface (`--bg-panel`) and crisp hairline + short-accent heading rules.
 * - Secondary: Lower copyright + frameless monochrome icon strip (`--bg-whisper`) housing zero-duplication
 *   icon links (Mail, About, RSS, Prologue), `>= 44×44px` on mobile/coarse pointers.
 * - Zero `line1`/`line3`, zero repeated links between upper and lower tiers, zero site-wide work/word totals.
 */
export function Colophon({
  className = "",
  colophonCopy,
  p3ColophonCopy,
  mobileAppCopy,
}: Readonly<ColophonProps>) {
  const colophon = colophonCopy ?? SITE_COPY.chrome.colophon;
  const p3 = p3ColophonCopy ?? P3_UI_COPY.colophon;
  const mobile = mobileAppCopy ?? MOBILE_APP_COPY;

  return (
    <footer
      className={`border-t border-[var(--border-hair)] bg-[var(--bg-panel)] ${className}`.trim()}
    >
      {/* Upper Tier: Asymmetric Two-Column Literary Colophon */}
      <div className="mx-auto grid max-w-[1200px] grid-cols-1 gap-8 px-4 py-9 sm:px-6 lg:grid-cols-[1.35fr_1fr] lg:gap-12 lg:py-10">
        {/* Column 1: Identity & Copyright */}
        <section aria-labelledby="ps-footer-brand-heading" className="min-w-0">
          <div className="border-b border-[var(--border-hair)]">
            <h2
              id="ps-footer-brand-heading"
              className="m-0 inline-block border-b border-[var(--ink-secondary)] pb-2 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-normal tracking-[0.06em] text-[var(--ink-primary)]"
            >
              {colophon.foundedLabel}
            </h2>
          </div>

          <div className="mt-4 flex items-start gap-3.5">
            <div className="shrink-0 pt-0.5">
              <BrandMark variant="ink" size={32} interactiveHover={false} />
            </div>
            <p className="ps-colophon-balanced m-0 max-w-[44ch] font-[family-name:var(--font-body-serif)] text-[0.875rem] leading-[1.85] text-[var(--ink-secondary)]">
              {colophon.line2}
            </p>
          </div>
        </section>

        {/* Column 2: Contact Details (Zero Duplication with Lower Icon Strip) */}
        <section aria-labelledby="ps-footer-contact-heading" className="min-w-0">
          <div className="border-b border-[var(--border-hair)]">
            <h2
              id="ps-footer-contact-heading"
              className="m-0 inline-block border-b border-[var(--ink-secondary)] pb-2 font-[family-name:var(--font-display-serif)] text-[0.95rem] font-normal tracking-[0.06em] text-[var(--ink-primary)]"
            >
              {p3.contactHeading}
            </h2>
          </div>

          <dl className="m-0 mt-4 flex flex-col gap-2 font-[family-name:var(--font-body-serif)] text-[0.875rem] leading-[1.8] text-[var(--ink-secondary)]">
            <div className="flex flex-wrap items-baseline gap-x-1.5">
              <dt className="font-normal text-[var(--ink-primary)]">{p3.emailLabel}：</dt>
              <dd className="m-0">
                <a
                  href={`mailto:${p3.emailAddress}`}
                  lang="en"
                  className="text-[var(--ink-secondary)] underline decoration-[var(--border-control)] underline-offset-[0.26em] transition-colors duration-[140ms] hover:text-[var(--ink-primary)] hover:decoration-[var(--ink-primary)]"
                >
                  {p3.emailAddress}
                </a>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Lower Bar: Copyright + Frameless Monochrome Icon Strip */}
      <div
        data-ps-colophon-bar="true"
        className="border-t border-[var(--border-hair)] bg-[var(--bg-whisper)]"
      >
        <div className="mx-auto flex max-w-[1200px] flex-col items-center justify-between gap-2 px-4 py-3.5 sm:flex-row sm:px-6">
          <p className="m-0 font-[family-name:var(--font-body-serif)] text-[0.8125rem] tracking-[0.03em] text-[var(--ink-muted)] tabular-nums">
            {p3.copyrightLine}
          </p>

          <nav
            aria-label={colophon.aboutLabel}
            className="flex items-center gap-1 text-[var(--ink-secondary)]"
          >
            <a
              href={`mailto:${p3.emailAddress}`}
              aria-label={p3.emailIconAria}
              title={p3.emailIconAria}
              className="ps-icon-action h-[36px] w-[36px] max-sm:h-[44px] max-sm:w-[44px]"
            >
              <Icon name="mail" size={16} />
            </a>
            <Link
              href="/bulletins"
              aria-label={p3.bulletinsIconAria}
              title={p3.bulletinsIconAria}
              className="ps-icon-action h-[36px] w-[36px] max-sm:h-[44px] max-sm:w-[44px]"
            >
              <Icon name="file-text" size={16} />
            </Link>
            <Link
              href="/about"
              aria-label={colophon.aboutLabel}
              title={colophon.aboutLabel}
              className="ps-icon-action h-[36px] w-[36px] max-sm:h-[44px] max-sm:w-[44px]"
            >
              <Icon name="info" size={16} />
            </Link>
            <Link
              href="/feed.xml"
              aria-label={colophon.rssLabel}
              title={colophon.rssLabel}
              className="ps-icon-action h-[36px] w-[36px] max-sm:h-[44px] max-sm:w-[44px]"
            >
              <Icon name="rss" size={16} />
            </Link>
            <AppDownloadIconTrigger ariaLabel={mobile.updateCheckAction} />
            <Link
              href="/"
              aria-label={colophon.backToPrologue}
              title={colophon.backToPrologue}
              className="ps-icon-action h-[36px] w-[36px] max-sm:h-[44px] max-sm:w-[44px]"
            >
              <Icon name="feather" size={16} />
            </Link>
          </nav>
        </div>
      </div>
    </footer>
  );
}
