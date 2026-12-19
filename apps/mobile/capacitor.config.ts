import type { CapacitorConfig } from "@capacitor/cli";

const DEFAULT_SERVER_URL = "https://powlshaw.com";

function resolveServerOrigin(): URL {
  const raw = (process.env["POWLSHAW_APP_URL"] ?? DEFAULT_SERVER_URL).trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported POWLSHAW_APP_URL protocol: ${parsed.protocol}`);
  }
  return parsed;
}

function buildAllowNavigation(hostname: string): string[] {
  const normalized = hostname.toLowerCase();
  const hosts = new Set<string>([normalized]);
  if (normalized.startsWith("www.")) {
    hosts.add(normalized.slice(4));
  } else if (normalized.includes(".") && !/^\d+(?:\.\d+){3}$/.test(normalized)) {
    hosts.add(`www.${normalized}`);
  }
  return Array.from(hosts);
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
    allowNavigation: buildAllowNavigation(serverOrigin.hostname),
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
      launchShowDuration: 3000,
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
  },
};

export default config;
