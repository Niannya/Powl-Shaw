import { Suspense, type ReactNode } from "react";
import { AppBottomNav } from "@/components/editorial/AppBottomNav";
import { BackToTopButton } from "@/components/editorial/BackToTopButton";
import { Colophon } from "@/components/editorial/Colophon";
import { EditorialHeader } from "@/components/editorial/EditorialHeader";
import { EditorialZoneScope } from "@/components/editorial/EditorialZoneScope";
import { getResolvedExtraCopyCached, getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";

import {
  loadCurrentReadingNavigation,
  loadEventNavigation,
  type CurrentReadingNavItem,
  type EventNavigation,
} from "./_lib/events-data";
import { getOptionalServerActor } from "./desk/_data";
import { getDatabase } from "@/server/db";
import { loadPublicAccountBadges } from "@/server/auth/public-badges";

async function AccountHeader({
  navigation,
  currentReadingBooks,
}: {
  navigation: EventNavigation;
  currentReadingBooks: readonly CurrentReadingNavItem[];
}) {
  const actor = await getOptionalServerActor();
  if (!actor) {
    return <EditorialHeader navigation={navigation} currentReadingBooks={currentReadingBooks} />;
  }
  const badge = (await loadPublicAccountBadges((await getDatabase()).client, [actor.id])).get(
    actor.id,
  );
  return (
    <EditorialHeader
      navigation={navigation}
      currentReadingBooks={currentReadingBooks}
      {...(badge
        ? {
            accountDisplayName: badge.nickname,
            accountAvatarUrl: badge.avatarUrl,
            accountSlug: badge.slug,
          }
        : {})}
    />
  );
}

/**
 * V6 `(editorial)` shell (`02 §2.1, §3.1`, `D70`, `D74`):
 * - Single-layer `58px` sticky translucent masthead + four switchable papers + dynamic Layer 2 zone scoping
 * - `overflow-x-clip` preserves `position: sticky` while allowing hero architectural bleeds with zero horizontal scroll
 * - Zero `headers()` / `cookies()` / `usePathname()` calls in layout; reads cached `'use cache'` site copy safely
 */
export default async function EditorialLayout({ children }: Readonly<{ children: ReactNode }>) {
  const [siteCopy, p3Copy, mobileAppCopy, navigation, currentReadingBooks] = await Promise.all([
    getResolvedSiteCopyCached(),
    getResolvedExtraCopyCached("p3"),
    getResolvedExtraCopyCached("mobileApp"),
    loadEventNavigation(),
    loadCurrentReadingNavigation(),
  ]);

  return (
    <EditorialZoneScope>
      <Suspense
        fallback={
          <EditorialHeader navigation={navigation} currentReadingBooks={currentReadingBooks} />
        }
      >
        <AccountHeader navigation={navigation} currentReadingBooks={currentReadingBooks} />
      </Suspense>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1200px] flex-1 px-4 pt-[var(--spacing-1)] pb-[var(--spacing-2)] sm:px-6"
      >
        {children}
      </main>
      <Colophon
        colophonCopy={siteCopy.chrome.colophon}
        p3ColophonCopy={p3Copy.colophon}
        mobileAppCopy={mobileAppCopy}
      />
      <BackToTopButton />
      <AppBottomNav />
    </EditorialZoneScope>
  );
}
