import { ViewTransition } from "react";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { PROLOGUE_EPIGRAPH_INIT_SCRIPT, PROLOGUE_EPIGRAPH_LEAD } from "@powlshaw/contracts";
import { BrandMark } from "@/components/primitives/BrandMark";
import { DayNightToggle } from "@/components/primitives/DayNightToggle";
import { GateFrameButton } from "@/components/primitives/GateFrameButton";
import { PaperSchemePopover } from "@/components/primitives/PaperSchemePopover";
import { PrologueAudioFeather } from "@/components/primitives/PrologueAudioFeather";
import { PrologueTimeMachineTrigger } from "@/components/primitives/PrologueTimeMachineTrigger";
import { PrologueInteractiveEpigraph } from "@/components/editorial/PrologueInteractiveEpigraph";
import {
  DEFAULT_EPIGRAPH_POOL,
  DEFAULT_PROLOGUE_AUDIO_ASSET_KEY,
  PROLOGUE_CURATED_EPIGRAPH_POOL,
  SITE_COPY,
} from "@/config/site-copy";
import { STATIC_PROLOGUE_AUDIO_PATH } from "@/lib/ui/prologue-audio-manifest.generated";
import { getPrologueCachedData } from "@/server/queries/prologue";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const [data, catalog] = await Promise.all([
    getPrologueCachedData().catch(() => null),
    getResolvedSiteCopyCached(),
  ]);
  const title = data
    ? `${data.copy.brandTitle} · ${data.copy.brandLatin}`
    : catalog.chrome.siteTitle;
  return {
    title: {
      absolute: title,
    },
    description: catalog.chrome.siteDescription,
    robots: { index: true, follow: true },
  };
}

function normalizePoolForPrePaintScript(lines: readonly string[]): readonly string[] {
  return lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith(`“${PROLOGUE_EPIGRAPH_LEAD}”`)) {
      return `${PROLOGUE_EPIGRAPH_LEAD}${trimmed.slice(PROLOGUE_EPIGRAPH_LEAD.length + 2)}`;
    }
    return trimmed;
  });
}

function isSamePool(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/*
 * Prologue vertical-spine composition (`09 §2.1`, `02 §5.1.1`, `refactoring-ui §2.1 / §3.6`):
 * - Zero subtitle text per user alignment; icon-only 4-paper switcher + day/night toggle in top-right.
 * - Live `'use cache'` data from `getPrologueCachedData()`, falling back to user's curated 12 lines
 *   (`PROLOGUE_CURATED_EPIGRAPH_POOL` from `抽取库.txt`) when DB `prologue.epigraph_pool` is unset.
 * - Pre-paint frozen `PROLOGUE_EPIGRAPH_INIT_SCRIPT` swaps `pool[0]` with zero blank frame / zero CLS,
 *   then `PrologueInteractiveEpigraph` takes over click-to-cycle with `240ms` fade-in.
 * - Dual `GateFrameButton` gates (`进入质明集` / `空房间`) trigger `<ViewTransition>` bird-return.
 * - Corner feather hidden soundtrack (`0.28` volume, `800ms` fade) stops on route exit.
 */
export default async function ProloguePage() {
  const liveData = await getPrologueCachedData().catch(() => null);
  const copy = liveData?.copy ?? SITE_COPY.prologue;

  // Use admin-configured DB pool when customized (value-compared since `'use cache'` clones arrays);
  // otherwise default to user's curated 12 lines (`抽取库.txt`)
  const isCustomDbPool =
    liveData !== null &&
    liveData.epigraphPool.length > 0 &&
    !isSamePool(liveData.epigraphPool, DEFAULT_EPIGRAPH_POOL);
  const rawPool = isCustomDbPool ? liveData.epigraphPool : PROLOGUE_CURATED_EPIGRAPH_POOL;
  const epigraphPool = normalizePoolForPrePaintScript(rawPool);
  const initialEpigraph = epigraphPool[0] ?? PROLOGUE_CURATED_EPIGRAPH_POOL[0];
  const serializedPool = JSON.stringify(epigraphPool).replace(/</g, "\\u003c");

  const audioAssetKey =
    liveData?.audioAssetKey ?? DEFAULT_PROLOGUE_AUDIO_ASSET_KEY ?? STATIC_PROLOGUE_AUDIO_PATH;

  return (
    <main
      data-shell="prologue"
      data-zone="prologue"
      className="grid min-h-dvh grid-rows-[auto_1fr_auto] bg-[var(--bg-page)] pt-[max(1.25rem,var(--safe-area-top))] pr-[max(1.5rem,var(--safe-area-right))] pb-[max(1.25rem,var(--safe-area-bottom))] pl-[max(1.5rem,var(--safe-area-left))] sm:pt-[max(1.75rem,var(--safe-area-top))] sm:pr-[max(2.5rem,var(--safe-area-right))] sm:pb-[max(1.75rem,var(--safe-area-bottom))] sm:pl-[max(2.5rem,var(--safe-area-left))]"
    >
      <div className="flex min-h-11 items-center justify-end gap-1.5 sm:min-h-9">
        <PaperSchemePopover />
        <DayNightToggle />
      </div>

      <section
        aria-labelledby="ps-prologue-title"
        className="mx-auto flex w-full max-w-[30rem] flex-col items-center justify-center pt-6 pb-14 text-center sm:pt-8 sm:pb-20"
      >
        <header className="flex flex-col items-center gap-3.5 sm:gap-4">
          <div className="scale-[0.86] sm:scale-100">
            <BrandMark size={56} enableViewTransition ariaLabel={copy.sealAriaLabel} />
          </div>

          <ViewTransition name="ps-brand-wordmark" share="ps-bird-morph" default="none">
            <h1
              id="ps-prologue-title"
              className="m-0 w-fit font-[family-name:var(--font-display-serif)] text-[1.75rem] leading-[1.2] font-normal tracking-[0.04em] text-[var(--ink-primary)] sm:text-[2rem]"
            >
              <span>{copy.brandTitle}</span>{" "}
              <span
                lang="en"
                className="tracking-[0.06em]"
                style={{ fontVariantCaps: "all-small-caps" }}
              >
                {copy.brandLatin}
              </span>
            </h1>
          </ViewTransition>
        </header>

        <PrologueInteractiveEpigraph pool={epigraphPool} initialLine={initialEpigraph} />
        <script
          id="ps-epigraph-pool"
          type="application/json"
          dangerouslySetInnerHTML={{ __html: serializedPool }}
        />
        <script dangerouslySetInnerHTML={{ __html: PROLOGUE_EPIGRAPH_INIT_SCRIPT }} />

        <nav
          aria-label={`${copy.brandTitle} ${copy.brandLatin}`}
          className="mt-9 flex w-full justify-center sm:mt-10"
        >
          <ul className="m-0 flex w-full max-w-full list-none flex-col items-center gap-5 p-0">
            <li className="flex w-full justify-center">
              <GateFrameButton
                href="/home"
                variant="primary"
                labelLang={
                  /^[A-Za-z0-9\s.,!?'"&\-·]+$/u.test(copy.primaryActionLabel.trim())
                    ? "en"
                    : undefined
                }
                birdReturnTransition
                className="w-[min(100%,14rem)]"
              >
                {copy.primaryActionLabel}
              </GateFrameButton>
            </li>
            <li className="flex w-full justify-center">
              <GateFrameButton
                href="/reading"
                variant="secondary"
                labelLang={
                  /^[A-Za-z0-9\s.,!?'"&\-·]+$/u.test(copy.secondaryActionLabel.trim())
                    ? "en"
                    : undefined
                }
                birdReturnTransition
                className="w-[min(100%,11.25rem)]"
              >
                {copy.secondaryActionLabel}
              </GateFrameButton>
            </li>
          </ul>
        </nav>
      </section>

      <footer className="grid min-h-11 grid-cols-[minmax(44px,1fr)_auto_minmax(44px,1fr)] items-center gap-2 sm:min-h-9">
        <div className="flex justify-start">
          <PrologueTimeMachineTrigger />
        </div>
        <span
          lang="en"
          className="text-center font-[family-name:var(--font-mono)] text-[0.75rem] leading-none tracking-[0.08em] text-[var(--ink-muted)] tabular-nums"
        >
          {copy.colophonLabel}
        </span>
        <div className="flex justify-end">
          <PrologueAudioFeather
            audioAssetKey={audioAssetKey}
            ariaLabel={copy.audioToggleAriaLabel}
          />
        </div>
      </footer>
    </main>
  );
}
