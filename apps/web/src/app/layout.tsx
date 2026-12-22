import { SiteCopyProvider } from "@/lib/ui/site-copy-context";
import {
  getExtendedCopyOverridesCached,
  getResolvedSiteCopyCached,
  getSiteCopyOverridesCached,
} from "@/lib/ui/site-copy-server";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { NativeAppBridge } from "@/components/editorial/NativeAppBridge";
import { NavigationHistoryTracker } from "@/lib/ui/nav-history";
import { THEME_INIT_SCRIPT } from "@powlshaw/contracts";
import { PRELOAD_FONT_URLS } from "@/lib/ui/fonts-preload.generated";
import "@/styles/globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F6F3" },
    { media: "(prefers-color-scheme: dark)", color: "#161412" },
  ],
};

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    applicationName: catalog.prologue.brandTitle,
    title: {
      default: catalog.chrome.siteTitle,
      template: `%s · ${catalog.prologue.brandTitle} ${catalog.prologue.brandLatin}`,
    },
    description: catalog.chrome.siteDescription,
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      title: catalog.prologue.brandTitle,
      statusBarStyle: "default",
    },
    formatDetection: {
      telephone: false,
    },
    robots: { index: false, follow: false },
    icons: {
      icon: [
        { url: "/favicon.svg", type: "image/svg+xml" },
        { url: "/favicon.ico", sizes: "48x48" },
        { url: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
        { url: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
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
            fetchPriority={href.includes("Newsreader") ? "low" : undefined}
            crossOrigin="anonymous"
          />
        ))}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <NavigationHistoryTracker />
        <NativeAppBridge />
        <SiteCopyProvider overrides={overrides} extraOverrides={extraOverrides}>
          {children}
        </SiteCopyProvider>
      </body>
    </html>
  );
}
