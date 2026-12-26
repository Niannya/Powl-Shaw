import { useEffect, useMemo, useReducer, useState } from "react";

export type ReadingRestMinutes = 0 | 20 | 30 | 45;
const minute = 60_000;

/** Share foreground boundaries with progress tracking, without committing progress. */
export function observeReadingVisibility(change: (visible: boolean) => void) {
  let suspended = false;
  const update = () => change(!suspended && !document.hidden);
  const suspend = () => {
    suspended = true;
    update();
  };
  const resume = () => {
    suspended = false;
    update();
  };
  const controller = new AbortController();
  const { signal } = controller;
  document.addEventListener("visibilitychange", update, { signal });
  document.addEventListener("freeze", suspend, { signal });
  document.addEventListener("resume", resume, { signal });
  window.addEventListener("pagehide", suspend, { signal });
  window.addEventListener("pageshow", resume, { signal });
  update();
  return () => controller.abort();
}

/** A paused deadline retains only its unspent foreground time. */
export function createReadingRestClock(minutes: ReadingRestMinutes, now = () => performance.now()) {
  let remaining = minutes ? minutes * minute : Infinity;
  let deadline: number | null = null;
  const remainingMs = () => (deadline === null ? remaining : Math.max(0, deadline - now()));
  function reset(delay: number) {
    remaining = delay;
    if (deadline !== null) deadline = now() + delay;
  }
  return {
    remainingMs,
    resume() {
      deadline ??= now() + remaining;
    },
    pause() {
      remaining = remainingMs();
      deadline = null;
    },
    snooze() {
      if (minutes) reset(5 * minute);
    },
    dismiss() {
      reset(Infinity);
    },
  };
}

interface RestOptions {
  minutes: ReadingRestMinutes;
  active: boolean;
  paused: boolean;
}

/** Mount once per reading session. The UI consumes due at the next turn or scroll stop. */
export function useReadingRestClock({ minutes, active, paused }: RestOptions) {
  const clock = useMemo(() => createReadingRestClock(minutes), [minutes]);
  const [reminder, setReminder] = useState<{ clock: typeof clock; visible: boolean } | null>(null);
  const [round, restart] = useReducer((value: number) => value + 1, 0);
  const running = minutes !== 0 && active && !paused;
  useEffect(() => {
    if (!running) {
      clock.pause();
      setReminder(null);
      return;
    }
    let timer: number | undefined;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      const delay = clock.remainingMs();
      if (delay === 0)
        setReminder((old) => (old?.clock === clock ? old : { clock, visible: false }));
      else if (Number.isFinite(delay)) {
        timer = window.setTimeout(() => {
          if (!stopped) schedule();
        }, Math.ceil(delay));
      }
    };
    const unsubscribe = observeReadingVisibility((visible) => {
      window.clearTimeout(timer);
      if (visible) {
        clock.resume();
        schedule();
      } else {
        clock.pause();
        setReminder(null);
      }
    });
    return () => {
      stopped = true;
      unsubscribe();
      window.clearTimeout(timer);
      clock.pause();
    };
  }, [clock, running, round]);

  const due = running && reminder?.clock === clock;
  const reveal = () => {
    if (!due || document.hidden || window.getSelection()?.isCollapsed === false) return;
    setReminder((old) => (old?.clock === clock && !old.visible ? { clock, visible: true } : old));
  };
  return {
    due,
    visible: due && reminder.visible,
    onPageTurn: reveal,
    onScrollPause: reveal,
    message: "读了一会儿，歇歇眼睛吧",
    snooze() {
      if (!running) return;
      clock.snooze();
      setReminder(null);
      restart();
    },
    dismiss() {
      if (!running) {
        clock.pause();
        setReminder(null);
        return;
      }
      clock.dismiss();
      setReminder(null);
    },
  };
}
