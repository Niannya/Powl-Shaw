import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type ActiveSurface = "Shell" | "Reader" | "Community";
export type TopLayer =
  | "Lightbox"
  | "FootnoteSlip"
  | "Sheet"
  | "SelectionDock"
  | "JumpMemorySlip"
  | "SearchPreview"
  | "HUD"
  | "Frontispiece"
  | "None";
export interface BackState {
  ActiveSurface: ActiveSurface;
  TopLayer: TopLayer;
}
export interface BackStack {
  surface: ActiveSurface;
  /** Bottom to top, excluding the surface itself. */
  layers: readonly Exclude<TopLayer, "None">[];
}
export function snapshotBack(stack: BackStack): BackState {
  return { ActiveSurface: stack.surface, TopLayer: stack.layers.at(-1) ?? "None" };
}

/** Return null only for system exit. Preview and cancellation preserve identity. */
export function reduceBack(
  stack: BackStack,
  phase: "start" | "progress" | "cancel" | "commit",
): BackStack | null {
  if (phase !== "commit") return stack;
  if (stack.layers.length) return { ...stack, layers: stack.layers.slice(0, -1) };
  return stack.surface === "Shell" ? null : { surface: "Shell", layers: [] };
}

export interface ShortcutBook {
  bookId: string;
  title: string;
}
export function shortcutTitle(title: string, privacyVeilEnabled: boolean) {
  return privacyVeilEnabled || !title.trim() ? "继续阅读" : "继续阅读《" + title.trim() + "》";
}
interface DeviceEvents {
  backStart: { progress: number };
  backProgress: { progress: number };
  backCancel: { progress: number };
  backCommit: BackState;
  openBook: { bookId: string };
}
export interface DeviceBridgePlugin {
  lookupTerm(options: { term: string }): Promise<void>;
  setPrivacyVeil(options: { enabled: boolean; paperBgHex: string; isDark: boolean }): Promise<void>;
  updateDynamicShortcuts(options: {
    books: readonly ShortcutBook[];
    privacyVeilEnabled: boolean;
  }): Promise<void>;
  setBackState(state: BackState): Promise<void>;
  addListener<K extends keyof DeviceEvents>(
    event: K,
    listener: (event: DeviceEvents[K]) => void,
  ): Promise<PluginListenerHandle>;
}
export const DeviceBridge = registerPlugin<DeviceBridgePlugin>("PowlShawDeviceBridge");

/** Install once in the shell. Publish snapshotBack after other navigation changes too. */
export async function bindBackStack(
  read: () => BackStack,
  apply: (next: BackStack) => void,
  native: Pick<DeviceBridgePlugin, "addListener" | "setBackState"> = DeviceBridge,
) {
  const listener = await native.addListener("backCommit", async (committed) => {
    const stack = read();
    const current = snapshotBack(stack);
    if (
      current.ActiveSurface === committed.ActiveSurface &&
      current.TopLayer === committed.TopLayer
    ) {
      const next = reduceBack(stack, "commit");
      if (next) {
        apply(next);
        await native.setBackState(snapshotBack(next));
        return;
      }
    }
    await native.setBackState(current);
  });
  try {
    await native.setBackState(snapshotBack(read()));
    return listener;
  } catch (error) {
    await listener.remove();
    throw error;
  }
}
