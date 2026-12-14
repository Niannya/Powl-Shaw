import { SiteCopyProvider } from "@/lib/ui/site-copy-context";
import {
  getExtendedCopyOverridesCached,
  getResolvedSiteCopyCached,
  getSiteCopyOverridesCached,
} from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { NavigationHistoryTracker } from "@/lib/ui/nav-history";
import { THEME_INIT_SCRIPT } from "@powlshaw/contracts";
import { PRELOAD_FONT_URLS } from "@/lib/ui/fonts-preload.generated";
import "@/styles/globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: {
      default: catalog.chrome.siteTitle,
      template: `%s · ${catalog.prologue.brandTitle} ${catalog.prologue.brandLatin}`,
    },
    description: catalog.chrome.siteDescription,
    robots: { index: false, follow: false },
    icons: {
      icon: [
        { url: "/favicon.svg", type: "image/svg+xml" },
        { url: "/favicon.ico", sizes: "48x48" },
      ],
      apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
    },
  };
}

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const [overrides, extraOverrides] = await Promise.all([
    getSiteCopyOverridesCached(),
    getExtendedCopyOverridesCached(),
  ]);
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        {PRELOAD_FONT_URLS.map((href) => (
          <link
            key={href}
            rel="preload"
            href={href}
            as="font"
            type="font/woff2"
            crossOrigin="anonymous"
          />
        ))}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <NavigationHistoryTracker />
        <SiteCopyProvider overrides={overrides} extraOverrides={extraOverrides}>
          {children}
        </SiteCopyProvider>
      </body>
    </html>
  );
}
