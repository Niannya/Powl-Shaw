import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import type { ClientPort } from "@/ports/client-port";
import type {
  BookTypographyOverride,
  CustomReadingFont,
  ReaderTypographyPrefs,
} from "@/ports/types";
import { READING_FONT_PRESETS } from "./v3-tokens";

type Override = BookTypographyOverride | null;
type Session = {
  bookId: string;
  generation: number;
  confirmed: Override;
  pending: Override[];
};

function mergeTypography(global: ReaderTypographyPrefs, book: Override): ReaderTypographyPrefs {
  if (!book) return global;
  return {
    ...global,
    fontKey: book.fontFamily ?? global.fontKey,
    usePublisherStyles: book.usePublisherStyles ?? global.usePublisherStyles,
    fontSizePx: book.fontSizePx ?? global.fontSizePx,
    lineHeight: book.lineHeight ?? global.lineHeight,
    marginPreset: book.marginLevel ?? global.marginPreset,
    writingDirection: book.layoutMode ?? global.writingDirection,
    pageTurnMode: book.pageTurnAnimation ?? global.pageTurnMode,
    twoColumnDesktop:
      book.spreadColumns === undefined ? global.twoColumnDesktop : book.spreadColumns === 2,
  };
}

function preview(session: Session) {
  return session.pending.reduce<Override>(
    (current, patch) => (patch === null ? null : { ...current, ...patch }),
    session.confirmed,
  );
}

export function useBookTypography(
  port: ClientPort,
  global: ReaderTypographyPrefs,
  fonts: readonly CustomReadingFont[],
  generation: RefObject<number>,
  denied: RefObject<ReadonlySet<string>>,
  notify: (message: string, tone: "error") => void,
) {
  const current = useRef<Session | null>(null);
  const readSequence = useRef(0);
  const writes = useRef(new Map<string, Promise<void>>());
  const [state, setState] = useState<{
    session: Session;
    value: Override;
    error: string | null;
  } | null>(null);

  const clearBookTypography = useCallback(() => {
    ++readSequence.current;
    current.current = null;
    setState(null);
  }, []);

  // Read alongside the chapters. Only the winning open request commits either result.
  const loadBookTypography = useCallback(
    async (bookId: string) => {
      const request = ++readSequence.current;
      const owner = generation.current;
      const pending = writes.current.get(bookId);
      if (pending) await pending;
      let value: Override = null;
      let error: string | null = null;
      const valid = () =>
        request === readSequence.current &&
        owner === generation.current &&
        !denied.current.has(bookId);
      if (valid()) {
        try {
          value = await port.getBookTypography(bookId);
        } catch {
          error = "未能读取本书排版";
        }
      }
      return () => {
        if (!valid()) return;
        const session: Session = { bookId, generation: owner, confirmed: value, pending: [] };
        current.current = session;
        setState({ session, value, error });
        if (error) notify(error, "error");
      };
    },
    [denied, generation, notify, port],
  );

  const bookTypographyOverride = useMemo(() => {
    const value = state?.value;
    if (
      !value?.fontFamily ||
      READING_FONT_PRESETS.some((font) => font.key === value.fontFamily) ||
      fonts.some((font) => font.id === value.fontFamily)
    )
      return value ?? null;
    // A removed font must not force the global font into a different publisher mode.
    const fallback = { ...value };
    delete fallback.fontFamily;
    delete fallback.usePublisherStyles;
    return fallback;
  }, [fonts, state?.value]);
  const prefs = useMemo(
    () => mergeTypography(global, bookTypographyOverride),
    [global, bookTypographyOverride],
  );

  const session = state?.session;
  const patchBookTypography = useCallback(
    async (patch: Override) => {
      if (!session || session !== current.current) return;
      const { bookId } = session;
      const valid = () => session.generation === generation.current && !denied.current.has(bookId);
      if (!valid()) return;
      if (patch?.fontFamily !== undefined || patch?.usePublisherStyles !== undefined) {
        const base = mergeTypography(global, preview(session));
        patch = { fontFamily: base.fontKey, usePublisherStyles: base.usePublisherStyles, ...patch };
      }
      session.pending.push(patch);
      setState({ session, value: preview(session), error: null });

      // Rebase later edits on the last successful save, including after a failed reset.
      const write = async () => {
        if (!valid()) return;
        let error: string | null = null;
        try {
          session.confirmed = await port.patchBookTypography(bookId, patch);
        } catch {
          error = "未能保存本书排版，请重试";
        }
        session.pending.shift();
        if (current.current !== session || !valid()) return;
        setState({ session, value: preview(session), error });
        if (error) notify(error, "error");
      };
      const previous = writes.current.get(bookId);
      const pending = previous ? previous.then(write, write) : write();
      writes.current.set(bookId, pending);
      try {
        await pending;
      } finally {
        if (writes.current.get(bookId) === pending) writes.current.delete(bookId);
      }
    },
    [denied, generation, global, notify, port, session],
  );

  return {
    prefs,
    bookTypographyOverride,
    bookTypographyError: state?.error ?? null,
    patchBookTypography,
    loadBookTypography,
    clearBookTypography,
  };
}
