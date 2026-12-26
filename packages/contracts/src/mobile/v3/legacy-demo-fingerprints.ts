export const LEGACY_DEMO_VERSION = "legacy-demo-v1" as const;

export interface LegacyDemoFingerprint {
  readonly idSha256: string;
  readonly identitySha256: string;
  readonly contentSha256: string;
  readonly memoSha256: string | null;
}

export const LEGACY_DEMO_FINGERPRINTS: readonly LegacyDemoFingerprint[] = Object.freeze([
  Object.freeze({
    idSha256: "d8ccae5db8189be7223933354eea017683a0e69727ab7f77144e3660f1f67911",
    identitySha256: "8caf60ce39d3a3382e90ba4d5a9c20375bd53b5c70babe8eecffe8e42a177d8f",
    contentSha256: "116f0f6ee3dcc525e83c48238ed020e21cb8f73b0867d0129aa98276c0ad768a",
    memoSha256: "f8f511d5ba2ec718e59ea1e7292c766a049c7356237b335ec111ae6a81566e59",
  }),
  Object.freeze({
    idSha256: "f3fda8c96bde26386daf9d48491973038db9c51a40236127cbfbd726074b2aaa",
    identitySha256: "c805a32ab048461f37c720cd3761d485a8b4fcc855cf9b9cb9f6594739b452ff",
    contentSha256: "066f462ab9a7705fd42336442ecddb7acafb9d58e77ed4a37d583e7bc6fb0325",
    memoSha256: null,
  }),
  Object.freeze({
    idSha256: "c0fda0b91dffc7f207f98fd880a6be13076703f954817e6d929ce745aa0a5295",
    identitySha256: "e24f56a3fdcf5c7fe6753fafc1a70276e2b571c80746116e4ff1e65d742274f1",
    contentSha256: "6a4d0a007e016b9b23588dcf3902de5b73e01ea79763b5b04e0fa2ce2ff3eb76",
    memoSha256: null,
  }),
]);

export interface LegacyDemoChapter {
  readonly id: string;
  readonly paragraphs: readonly string[];
}
export interface LegacyDemoCandidate {
  readonly id: string;
  readonly stableIdentity: string;
  readonly chapters?: readonly LegacyDemoChapter[];
  readonly hasImportEvidence?: boolean;
  readonly sourcePath?: string;
  readonly sourceSize?: number;
  readonly sourceExtension?: string;
  readonly localFileReleased?: boolean;
}

export function canonicalizeLegacyDemoChapters(chapters: readonly LegacyDemoChapter[]): string {
  return JSON.stringify(
    chapters.map(({ id, paragraphs }) => [
      id,
      paragraphs.map((p) => p.replace(/\r\n?/g, "\n").normalize("NFC")),
    ]),
  );
}

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Missing evidence never authorizes deletion. Callers supply additional import
// evidence from their own partition and quarantine incomplete snapshots.
async function identify(book: LegacyDemoCandidate) {
  if (
    book.hasImportEvidence ||
    book.sourcePath ||
    book.sourceSize !== undefined ||
    book.sourceExtension ||
    book.localFileReleased ||
    !book.chapters?.length
  )
    return;
  const id = await sha256("legacy-demo-id-v1:" + book.id);
  const candidate = LEGACY_DEMO_FINGERPRINTS.find((f) => f.idSha256 === id);
  if (
    !candidate ||
    candidate.identitySha256 !== (await sha256("legacy-demo-identity-v1:" + book.stableIdentity))
  )
    return;
  if (candidate.contentSha256 === (await sha256(canonicalizeLegacyDemoChapters(book.chapters))))
    return candidate;
}

export async function matchLegacyDemoFingerprint(book: LegacyDemoCandidate): Promise<boolean> {
  return (await identify(book)) !== undefined;
}

// A positive book match says nothing about a user's memo.
export async function matchLegacyDemoMemo(
  book: LegacyDemoCandidate,
  memo: string,
): Promise<boolean> {
  const candidate = await identify(book);
  return (
    !!candidate?.memoSha256 &&
    candidate.memoSha256 === (await sha256("legacy-demo-memo-v1:" + memo))
  );
}
