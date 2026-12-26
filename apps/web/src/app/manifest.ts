import type { MetadataRoute } from "next";
import { SITE_COPY } from "../config/site-copy";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: SITE_COPY.chrome.siteTitle,
    short_name: SITE_COPY.prologue.brandTitle,
    description: SITE_COPY.chrome.siteDescription,
    start_url: "/home",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#F7F6F3",
    theme_color: "#F7F6F3",
    lang: "zh-CN",
    categories: ["books", "literature", "reading"],
    icons: [
      {
        src: "/brand/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
