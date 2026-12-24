import { Capacitor, registerPlugin, WebPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  hostPort,
  type ReaderCommand,
  type ReaderEvent,
  type ReaderEnvelope,
  type ReaderHostPort,
  type Transport,
} from "../reader/protocol";
import type { Partition } from "./sqlite";

export type ReaderPlan = "C" | "A-prime";
export type ViewportInsets = { top: number; bottom: number; left: number; right: number };
export type OpenReaderOptions = Partition & {
  bookId: string;
  plan: ReaderPlan;
  insets?: ViewportInsets;
};
export type ReaderAsset = Partition & { bookId: string; path: string; mimeType: string };
export interface ReaderKey {
  sessionKey: string;
  generation: number;
}
export interface NativeReaderSession extends ReaderKey {
  controllerUrl: string;
  baseUrl: string;
  nonce: string;
  plan: ReaderPlan;
  ttlMs: number;
}
export interface SecurityProbe {
  planC: boolean;
  generationInvalidated: boolean;
  cookiesDisabled?: boolean;
  httpDisabled?: boolean;
  readerExcluded?: boolean;
  webMessageListener?: boolean;
  modernBridge?: boolean;
}
export interface ReaderHostPlugin {
  stageAsset(
    options: ReaderAsset & { base64: string },
  ): Promise<{ bytes: number; urlPath: string }>;
  readAssetDataUrl(options: ReaderAsset): Promise<{ dataUrl: string }>;
  setViewportInsets(insets: ViewportInsets): Promise<void>;
  renewSession(key: ReaderKey): Promise<ReaderKey & { ttlMs: number }>;
  stageChapter(
    options: Partition & { bookId: string; path: string; html: string },
  ): Promise<{ bytes: number }>;
  openSession(options: OpenReaderOptions): Promise<NativeReaderSession>;
  closeSession(key: ReaderKey): Promise<void>;
  sendCommand(message: ReaderEnvelope<ReaderCommand>): Promise<void>;
  runSecurityProbe(): Promise<SecurityProbe>;
  addListener(
    name: "readerEvent",
    callback: (event: ReaderEnvelope<ReaderEvent>) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    name: "sessionClosed",
    callback: (key: ReaderKey & { expired?: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}
class BrowserReader extends WebPlugin implements ReaderHostPlugin {
  async stageAsset(): Promise<never> {
    throw this.unavailable("Native storage unavailable");
  }
  async readAssetDataUrl(): Promise<never> {
    throw this.unavailable("Native storage unavailable");
  }
  async setViewportInsets(): Promise<never> {
    throw this.unavailable("No native reader session");
  }
  async renewSession(): Promise<never> {
    throw this.unavailable("No native reader session");
  }
  async stageChapter(): Promise<{ bytes: number }> {
    return { bytes: 0 };
  }
  async openSession(): Promise<never> {
    throw this.unavailable("Reader sessions require the native app");
  }
  async sendCommand(): Promise<never> {
    throw this.unavailable("No native reader session");
  }
  async closeSession() {}
  async runSecurityProbe() {
    return { planC: false, generationInvalidated: false };
  }
}
export const PowlShawReaderHost = registerPlugin<ReaderHostPlugin>("PowlShawReaderHost", {
  web: () => new BrowserReader(),
});
export const hasNativeReader = () =>
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("PowlShawReaderHost");

const origin = "https://psreader.androidplatform.net";

// Register before opening A′ so an immediate ready event cannot outrun the host.
export async function openNativeReader(
  options: OpenReaderOptions,
  frame: HTMLIFrameElement | null,
  onEvent: (event: ReaderEvent) => void,
): Promise<ReaderHostPort & { session: NativeReaderSession }> {
  const plugin = PowlShawReaderHost;
  const subscriptions: PluginListenerHandle[] = [];
  let session: NativeReaderSession | undefined;
  let channel: MessagePort | undefined;
  let closed = false,
    loaded = false;
  let port: ReaderHostPort | undefined;
  let receive: ((data: unknown) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending: ReaderEnvelope<ReaderEvent>[] = [];
  let ready = false;
  let finishHandshake: (() => void) | undefined;
  function close() {
    if (closed) return;
    closed = true;
    finishHandshake?.();
    clearTimeout(timer);
    window.removeEventListener("message", connect);
    frame?.removeEventListener("load", reload);
    channel?.close();
    if (frame && frame.src === session?.controllerUrl) frame.removeAttribute("src");
    for (const subscription of subscriptions) void subscription.remove();
    if (session)
      void plugin.closeSession({ sessionKey: session.sessionKey, generation: session.generation });
    port?.close();
  }
  function expired() {
    if (closed) return;
    close();
    onEvent({ type: "error", code: "SESSION_EXPIRED" });
  }
  function scheduleRenewal(session: NativeReaderSession) {
    if (closed) return;
    const { sessionKey, generation } = session;
    timer = setTimeout(
      async () => {
        try {
          const renewed = await plugin.renewSession({ sessionKey, generation });
          if (closed) return;
          if (
            renewed.sessionKey !== sessionKey ||
            renewed.generation !== generation ||
            !(renewed.ttlMs > 0)
          ) {
            expired();
            return;
          }
          session.ttlMs = renewed.ttlMs;
          scheduleRenewal(session);
        } catch {
          expired();
        }
      },
      Math.floor(session.ttlMs * 0.6),
    );
  }
  function reload() {
    if (loaded) close();
    loaded = true;
  }
  function connect(event: MessageEvent<unknown>) {
    if (
      closed ||
      !session ||
      !frame?.contentWindow ||
      channel ||
      event.origin !== origin ||
      event.source !== frame.contentWindow ||
      event.data !== session.nonce
    )
      return;
    window.removeEventListener("message", connect);
    const pair = new MessageChannel();
    channel = pair.port1;
    channel.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data !== "string" || data.length > 1048576) return;
      try {
        receive?.(JSON.parse(data));
      } catch {
        close();
      }
    };
    frame.contentWindow.postMessage(session.nonce, origin, [pair.port2]);
  }
  try {
    subscriptions.push(
      await plugin.addListener("readerEvent", (event) => {
        if (!session) {
          if (pending.length < 8) pending.push(event);
          return;
        }
        if (session.plan === "A-prime") receive?.(event);
      }),
    );
    subscriptions.push(
      await plugin.addListener("sessionClosed", (key) => {
        if (session?.sessionKey === key.sessionKey && session.generation === key.generation) {
          if (key.expired) expired();
          else close();
        }
      }),
    );
    session = await plugin.openSession(options);
    const current = session;
    const wire: Transport = {
      postMessage(value) {
        if (current.plan === "C") channel?.postMessage(JSON.stringify(value));
        else
          void plugin
            .sendCommand(value as ReaderEnvelope<ReaderCommand>)
            .catch((error: unknown) => {
              if (
                typeof error === "object" &&
                error &&
                "code" in error &&
                error.code === "SESSION_EXPIRED"
              )
                expired();
              else close();
            });
      },
      listen(listener) {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
      close,
    };
    port = hostPort(
      { sessionId: session.sessionKey, generation: session.generation },
      wire,
      (event) => {
        if (event.type === "ready") {
          ready = true;
          finishHandshake?.();
        }
        onEvent(event);
      },
    );
    scheduleRenewal(current);
    if (session.plan === "C") {
      if (
        !frame?.contentWindow ||
        new URL(session.controllerUrl).origin !== origin ||
        location.origin !== "https://localhost"
      )
        throw new Error("Expected a mounted reader iframe in the local shell");
      window.addEventListener("message", connect);
      frame.addEventListener("load", reload);
      frame.src = session.controllerUrl;
    } else for (const event of pending) receive?.(event);
    // Resolve only after the controller can receive its first command.
    if (!ready && !closed) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 5000);
        finishHandshake = () => {
          clearTimeout(timeout);
          resolve();
        };
      });
    }
    if (!ready || closed) {
      const fallback = !closed && session.plan === "C";
      close();
      if (fallback) return openNativeReader({ ...options, plan: "A-prime" }, null, onEvent);
      throw new Error("Reader handshake failed");
    }
    return { ...port, session, close };
  } catch (error) {
    close();
    throw error;
  }
}
