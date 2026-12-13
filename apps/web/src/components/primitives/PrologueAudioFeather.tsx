"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useEffect, useId, useRef, useState } from "react";
import {
  PROLOGUE_AUDIO_DEFAULT_VOLUME,
  PROLOGUE_AUDIO_FADE_MS,
  SAFE_PROLOGUE_AUDIO_KEY_REGEX,
} from "@powlshaw/contracts";

export interface PrologueAudioFeatherProps {
  /**
   * Configured prologue soundtrack key (`"/audio/..."` static path or `"audio/..."` R2 object key).
   * Renders nothing when `null` or invalid so unconfigured environments never emit 404 requests.
   */
  audioAssetKey: string | null;
  ariaLabel?: string;
  className?: string;
}

/**
 * Resolves a validated `prologue.audio_asset_key` to a playable same-origin or API route URL.
 */
export function resolvePrologueAudioSrc(audioAssetKey: string | null): string | null {
  if (typeof audioAssetKey !== "string") return null;
  const trimmed = audioAssetKey.trim();
  if (!trimmed || !SAFE_PROLOGUE_AUDIO_KEY_REGEX.test(trimmed)) return null;
  return trimmed.startsWith("/") ? trimmed : "/api/media/prologue/audio";
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function setElementVolume(audio: HTMLAudioElement, volume: number): void {
  try {
    audio.volume = clampVolume(volume);
  } catch {
    // Some mobile browsers treat HTMLMediaElement.volume as read-only.
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Detached singleton audio controller (`09 §2.1`, `D75`):
 * - Instantiates/loads audio ONLY on explicit click (`preload="none"`).
 * - Linearly ramps volume `0 -> PROLOGUE_AUDIO_DEFAULT_VOLUME (0.28)` over `800ms`.
 * - Continues an `800ms` fade-out across `/` route unmount before pausing & releasing the stream,
 *   unless `prefers-reduced-motion: reduce` or `pagehide` requests immediate stop.
 */
class PrologueAudioController {
  private audio: HTMLAudioElement | null = null;
  private loadedSrc: string | null = null;
  private rafId: number | null = null;
  private ownerToken: symbol | null = null;
  private onEndedCallback: (() => void) | null = null;
  private fadingOut = false;

  private cancelRamp(): void {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private rampVolume(
    audio: HTMLAudioElement,
    from: number,
    to: number,
    durationMs: number,
    onDone?: () => void,
  ): void {
    this.cancelRamp();
    if (durationMs <= 0 || prefersReducedMotion() || typeof window === "undefined") {
      setElementVolume(audio, to);
      onDone?.();
      return;
    }

    const start = window.performance.now();
    setElementVolume(audio, from);

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs);
      setElementVolume(audio, from + (to - from) * progress);
      if (progress < 1) {
        this.rafId = window.requestAnimationFrame(tick);
      } else {
        this.rafId = null;
        onDone?.();
      }
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private releaseAudio(audio: HTMLAudioElement): void {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (this.audio === audio) {
      this.audio = null;
      this.loadedSrc = null;
      this.fadingOut = false;
    }
  }

  private readonly handleEnded = (): void => {
    this.cancelRamp();
    this.fadingOut = false;
    if (this.audio) {
      setElementVolume(this.audio, 0);
      this.audio.currentTime = 0;
    }
    this.onEndedCallback?.();
  };

  private readonly handleError = (): void => {
    this.cancelRamp();
    this.fadingOut = false;
    this.onEndedCallback?.();
  };

  private ensureAudio(src: string): HTMLAudioElement {
    if (this.audio && this.loadedSrc === src) {
      return this.audio;
    }
    if (this.audio) {
      this.audio.removeEventListener("ended", this.handleEnded);
      this.audio.removeEventListener("error", this.handleError);
      this.releaseAudio(this.audio);
    }
    const audio = new Audio();
    audio.preload = "none";
    audio.loop = false;
    audio.src = src;
    setElementVolume(audio, 0);
    audio.addEventListener("ended", this.handleEnded);
    audio.addEventListener("error", this.handleError);
    this.audio = audio;
    this.loadedSrc = src;
    return audio;
  }

  async play(
    src: string,
    ownerToken: symbol,
    callbacks: { onEnded: () => void; onFailure: () => void },
  ): Promise<void> {
    this.ownerToken = ownerToken;
    this.onEndedCallback = callbacks.onEnded;
    this.fadingOut = false;

    const audio = this.ensureAudio(src);
    const startVol = audio.paused ? 0 : clampVolume(audio.volume);
    const targetVol = PROLOGUE_AUDIO_DEFAULT_VOLUME;
    const remainingRatio = targetVol > 0 ? Math.max(0, 1 - startVol / targetVol) : 1;
    const fadeMs = Math.round(PROLOGUE_AUDIO_FADE_MS * remainingRatio);

    setElementVolume(audio, startVol);

    try {
      await audio.play();
    } catch (error) {
      // Ignore AbortError caused by rapid pause or route navigation while starting.
      const aborted = error instanceof DOMException && error.name === "AbortError";
      if (!aborted && this.ownerToken === ownerToken && !this.fadingOut) {
        this.cancelRamp();
        callbacks.onFailure();
      }
      return;
    }

    if (this.ownerToken !== ownerToken || this.fadingOut) return;
    this.rampVolume(audio, startVol, targetVol, fadeMs);
  }

  pause(ownerToken: symbol): void {
    if (this.ownerToken !== ownerToken || !this.audio) return;
    this.fadingOut = true;
    const audio = this.audio;
    const startVol = clampVolume(audio.volume);
    const ratio = PROLOGUE_AUDIO_DEFAULT_VOLUME > 0 ? startVol / PROLOGUE_AUDIO_DEFAULT_VOLUME : 0;
    const fadeMs = Math.round(PROLOGUE_AUDIO_FADE_MS * Math.min(1, ratio));

    this.rampVolume(audio, startVol, 0, fadeMs, () => {
      if (this.fadingOut && this.audio === audio) {
        audio.pause();
        this.fadingOut = false;
      }
    });
  }

  fadeOutOnUnmount(ownerToken: symbol): void {
    if (this.ownerToken !== ownerToken) return;
    this.ownerToken = null;
    this.onEndedCallback = null;
    const audio = this.audio;
    if (!audio) return;
    if (audio.paused && !this.fadingOut) {
      this.cancelRamp();
      this.releaseAudio(audio);
      return;
    }
    this.fadingOut = true;
    const startVol = clampVolume(audio.volume);
    const ratio = PROLOGUE_AUDIO_DEFAULT_VOLUME > 0 ? startVol / PROLOGUE_AUDIO_DEFAULT_VOLUME : 0;
    const fadeMs = Math.round(PROLOGUE_AUDIO_FADE_MS * Math.min(1, ratio));

    this.rampVolume(audio, startVol, 0, fadeMs, () => {
      this.releaseAudio(audio);
    });
  }

  stopImmediately(ownerToken: symbol): void {
    if (this.ownerToken !== ownerToken) return;
    this.ownerToken = null;
    this.onEndedCallback = null;
    this.cancelRamp();
    if (this.audio) {
      setElementVolume(this.audio, 0);
      this.releaseAudio(this.audio);
    }
  }
}

const prologueAudioController = new PrologueAudioController();

/**
 * V6 Prologue Corner Hidden Soundtrack Trigger (`09 §2.1`, `02 §3.2`, `D20`, `D75`).
 * - Pure icon-only monochrome trigger (`aria-label` + `aria-pressed`, zero visible song title).
 * - Rests as a hairline feather (`--ink-muted`) and softens into dual acoustic waves (`--zone-accent`)
 *   while playing (`prefers-reduced-motion` performs an instant static frame switch).
 */
export function PrologueAudioFeather({
  audioAssetKey,
  ariaLabel: customAriaLabel,
  className = "",
}: Readonly<PrologueAudioFeatherProps>) {
  const catalog = useSiteCopy();
  const ariaLabel = customAriaLabel ?? catalog.prologue.audioToggleAriaLabel;

  const src = resolvePrologueAudioSrc(audioAssetKey);
  const instanceId = useId();
  const ownerTokenRef = useRef<symbol | null>(null);
  if (ownerTokenRef.current === null) {
    ownerTokenRef.current = Symbol(`ps-prologue-audio-${instanceId}`);
  }

  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    const ownerToken = ownerTokenRef.current;
    if (!ownerToken) return;

    const handlePageHide = () => {
      prologueAudioController.stopImmediately(ownerToken);
      setIsPlaying(false);
    };

    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      prologueAudioController.fadeOutOnUnmount(ownerToken);
    };
  }, []);

  if (src === null) return null;

  const handleToggle = () => {
    const ownerToken = ownerTokenRef.current;
    if (!ownerToken) return;

    if (isPlaying) {
      setIsPlaying(false);
      prologueAudioController.pause(ownerToken);
      return;
    }

    setIsPlaying(true);
    void prologueAudioController.play(src, ownerToken, {
      onEnded: () => setIsPlaying(false),
      onFailure: () => setIsPlaying(false),
    });
  };

  return (
    <button
      type="button"
      lang="zh-CN"
      onClick={handleToggle}
      aria-label={ariaLabel}
      aria-pressed={isPlaying}
      data-audio-state={isPlaying ? "playing" : "idle"}
      className={`ps-audio-feather h-[34px] w-[34px] max-sm:h-[44px] max-sm:w-[44px] ${className}`.trim()}
    >
      <span aria-hidden="true" className="grid h-[18px] w-[18px] place-items-center">
        {/* Resting state: static slender monochrome feather */}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.35}
          strokeLinecap="square"
          strokeLinejoin="miter"
          className="ps-audio-glyph ps-audio-glyph--feather col-start-1 row-start-1 h-[18px] w-[18px]"
        >
          <path d="M4.5 19.5L17.2 6.8" />
          <path d="M19.5 4.5C15.2 4.6 11.4 6.5 9.1 9.6L11.4 9.6L7.7 12.1C7.3 13.7 7.6 15.3 8.4 16.5C10.9 16.4 13.8 14.8 16.1 12.1C18.2 9.7 19.3 7.1 19.5 4.5Z" />
        </svg>

        {/* Playing state: twin gentle acoustic wave hairlines */}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.35}
          strokeLinecap="square"
          strokeLinejoin="miter"
          className="ps-audio-glyph ps-audio-glyph--waves col-start-1 row-start-1 h-[18px] w-[18px]"
        >
          <path
            d="M3.5 9.5C6.2 6.3 9.2 6.3 12 9.5C14.8 12.7 17.8 12.7 20.5 9.5"
            className="ps-audio-wave-1"
          />
          <path
            d="M3.5 14.8C6.2 11.6 9.2 11.6 12 14.8C14.8 18.0 17.8 18.0 20.5 14.8"
            className="ps-audio-wave-2"
          />
        </svg>
      </span>
    </button>
  );
}
