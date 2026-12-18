import type { CapacitorConfig } from "@capacitor/cli";

const DEFAULT_SERVER_URL = "https://powlshaw.vercel.app";

function resolveServerOrigin(): URL {
  const raw = (process.env["POWLSHAW_APP_URL"] ?? DEFAULT_SERVER_URL).trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported POWLSHAW_APP_URL protocol: ${parsed.protocol}`);
  }
  return parsed;
}

const serverOrigin = resolveServerOrigin();

const config: CapacitorConfig = {
  appId: "com.powlshaw.app",
  appName: "破晓",
  webDir: "dist",
  backgroundColor: "#F9F8F5",
  appendUserAgent: "PowlShawApp/1",
  server: {
    url: serverOrigin.origin,
    errorPath: "offline.html",
    cleartext: serverOrigin.protocol === "http:",
    androidScheme: "https",
    iosScheme: "capacitor",
    allowNavigation: [serverOrigin.hostname],
  },
  android: {
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    contentInset: "never",
    allowsLinkPreview: false,
    preferredContentMode: "mobile",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      launchAutoHide: true,
      launchFadeOutDuration: 180,
      backgroundColor: "#F9F8F5",
      showSpinner: false,
      splashFullScreen: false,
      splashImmersive: false,
    },
    SystemBars: {
      insetsHandling: "css",
      style: "DEFAULT",
    },
    Keyboard: {
      resizeOnFullScreen: true,
    },
  },
};

export default config;
