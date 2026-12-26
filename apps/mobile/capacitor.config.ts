import type { CapacitorConfig } from "@capacitor/cli";

function resolveServerOrigin(): URL | undefined {
  const raw = process.env["POWLSHAW_LEGACY_REMOTE_URL"]?.trim();
  if (!raw) return undefined;
  const parsed = new URL(raw);
  if (
    !["https:", "http:"].includes(parsed.protocol) ||
    parsed.hostname.replace(/\.+$/, "") === "psreader.androidplatform.net" ||
    parsed.hostname.includes("*")
  ) {
    throw new Error("Invalid POWLSHAW_LEGACY_REMOTE_URL");
  }
  return parsed;
}

const serverOrigin = resolveServerOrigin();

const config: CapacitorConfig = {
  appId: "com.powlshaw.app",
  appName: "破晓",
  webDir: "dist",
  backgroundColor: "#F7F6F3",
  appendUserAgent: "PowlShawApp/2",
  server: {
    ...(serverOrigin && { url: serverOrigin.origin }),
    errorPath: "offline.html",
    cleartext: serverOrigin?.protocol === "http:",
    androidScheme: "https",
    iosScheme: "capacitor",
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: process.env["POWLSHAW_DEBUG_WEBVIEW"] === "1",
  },
  ios: {
    contentInset: "never",
    allowsLinkPreview: false,
    preferredContentMode: "mobile",
  },
  plugins: {
    CapacitorCookies: { enabled: false },
    CapacitorHttp: { enabled: false },
    SplashScreen: {
      launchShowDuration: 3000,
      launchAutoHide: true,
      launchFadeOutDuration: 180,
      backgroundColor: "#F7F6F3",
      showSpinner: false,
      splashFullScreen: false,
      splashImmersive: false,
    },
    SystemBars: {
      insetsHandling: "css",
      style: "DEFAULT",
    },
  },
};

export default config;
