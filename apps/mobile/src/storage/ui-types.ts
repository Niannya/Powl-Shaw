import type { BookSourceKind } from "../lib/mobile-tokens";

export interface BunkoBookItem {
  readonly id: string;
  readonly stableIdentity: string;
  readonly title: string;
  readonly author: string;
  readonly sourceKind: BookSourceKind;
  readonly format: "EPUB" | "TXT" | "MD" | "CBZ" | "固定版式" | "共读" | "合订卷" | "单篇";
  readonly progressPct: number;
  readonly progressLabel: string;
  readonly chapterTitle: string;
  readonly zoneAccent?: "core" | "salon";
  readonly coverImage?: {
    readonly src: string;
    readonly width: number;
    readonly height: number;
  };
}

export interface ComicPageItem {
  readonly assetId: string;
  readonly sourceOrdinal: number;
  readonly label: string;
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

export interface ReadingDayRecord {
  readonly dateKey: string; // YYYY-MM-DD (local date)
  readonly seconds: number;
  readonly books: readonly {
    readonly bookId: string;
    readonly title: string;
    readonly seconds: number;
  }[];
}
