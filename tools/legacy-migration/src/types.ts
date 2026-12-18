/**
 * P3 历史迁移 bundle 冻结契约（主控锁定 · DSH 子任务只读消费）。
 *
 * 设计要点：
 * - 所有实体 id 由 `deterministicId()` 生成（26 字符 Crockford Base32，见 ids.ts），
 *   跨机器、跨轮次 100% 幂等。
 * - bundle 目录布局：
 *   `.local-data/migration-bundle/manifest.json`
 *   `.local-data/migration-bundle/html/<workId>.html`
 *   `.local-data/migration-bundle/media/<sha256>.<ext>`
 * - `sourceId` 一律为相对源根目录的 POSIX 路径（`/` 分隔），大小写保留。
 */

export type SkipReason =
  | "lock_file"
  | "word_frequency_sheet"
  | "d73_rule_sheet"
  | "duplicate_package"
  | "encrypted_archive"
  | "unsupported_type"
  | "empty_document"
  | "converted_source"
  | "duplicate_work"
  | "non_work";

export interface InventoryEntry {
  /** 相对源根目录的 POSIX 路径。 */
  readonly sourceId: string;
  readonly edition: number | null;
  readonly roundCode: string | null;
  readonly trackHint: string | null;
  readonly extension: string;
  readonly byteSize: number;
  /** 只读扫描得到的文件 sha256（跳过/锁文件可为 null）。 */
  readonly sha256: string | null;
  readonly skipReason: SkipReason | null;
}

export interface BundleEventTrack {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly trackVariant: "literary" | "fantasy" | "scifi" | "out_of_comp" | "special";
  readonly isOutOfCompBucket: boolean;
  readonly isTeaRoom: boolean;
  readonly sortOrder: number;
}

export interface BundleEvent {
  readonly id: string;
  readonly legacySourceId: string;
  readonly slug: string;
  readonly title: string;
  readonly category: "powlshaw_main" | "special_event";
  readonly editionNumber: number | null;
  readonly roundCode: string;
  readonly parentEventId: string | null;
  readonly status: "archived";
  readonly sortOrder: number;
  readonly manifestoMarkdown: string;
  readonly tracks: readonly BundleEventTrack[];
}

export interface BundleAuthor {
  readonly id: string;
  readonly legacySourceId: string;
  readonly slug: string;
  readonly displayName: string;
  readonly isClaimable: boolean;
  readonly linkVisibility: "strictly_isolated";
}

export type LayoutPreset =
  | "classic_book"
  | "ancient_sidenotes"
  | "quiet_poetry"
  | "dossier_archive"
  | "typewriter_mono"
  | "red_hash_manuscript"
  | "stage_script"
  | "parallel_columns"
  | "pdf_spread"
  | "long_gallery";

export interface BundleWork {
  readonly id: string;
  readonly legacySourceId: string;
  readonly eventId: string | null;
  readonly trackId: string | null;
  readonly slug: string;
  readonly title: string;
  readonly subtitleHook: string;
  /** 相对 bundle 根目录的 HTML 文件路径（`html/<workId>.html`）。 */
  readonly contentHtmlPath: string;
  /**
   * 正文纯文本（PDF 等无法渲染正文的稿件的 FTS 来源）。
   * 注意：运行时兼容真实历史 manifest —— 早期 p3-migration bundle 不含该字段，
   * importer 以 `typeof plainText === "string"` 守卫并回退到清洗后的 content_html。
   */
  readonly plainText: string;
  readonly wordCount: number;
  readonly layoutPreset: LayoutPreset;
  readonly structureMode: "single";
  readonly visibility: "published";
  readonly allowRobotsIndex: 0;
  readonly motifTag: "";
  readonly publishedYearMonth: string | null;
  readonly mediaSourceIds: readonly string[];
}

export interface BundleWorkAuthor {
  readonly id: string;
  readonly workId: string;
  readonly authorId: string;
  readonly sortOrder: number;
  readonly role: "owner" | "coauthor";
  readonly isRevealed: true;
}

export interface BundleSubmission {
  readonly id: string;
  readonly eventId: string;
  readonly trackId: string;
  readonly workId: string;
  readonly initialSubmittedAt: string;
  readonly advancementStatus:
    "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn";
  readonly sortOrder: number;
}

export interface BundleComment {
  readonly id: string;
  readonly legacySourceId: string;
  readonly workId: string;
  readonly displayName: string;
  readonly contentHtml: string;
  readonly createdAt: string;
}

export interface BundleSalonPost {
  readonly id: string;
  readonly legacySourceId: string;
  readonly channel: "threads";
  readonly title: string | null;
  readonly bodyMarkdown: string;
  readonly bodyHtml: string;
  readonly displayName: string;
  readonly referencedWorkIdsJson: "[]";
  readonly visibility: "public";
  readonly createdAt: string;
  readonly publishedAt: string | null;
}

export interface BundleEventJudge {
  readonly id: string;
  readonly eventId: string;
  /** 历史匿名席位必须携带 `${event_slug}:anon_judge:${slotIndex}` 命名空间。 */
  readonly legacySourceId: string;
  readonly judgePersonaAlias: string;
  /** 原始评议人标签，供审计与稳定槽位复核；不参与公开展示。 */
  readonly legacyReviewerLabel?: string;
  readonly sortOrder: number;
}

export interface BundleReview {
  readonly id: string;
  readonly legacySourceId: string;
  readonly eventId: string;
  readonly trackId: string;
  readonly submissionId: string | null;
  readonly judgeId: string | null;
  readonly judgeDisplayName: string;
  readonly bodyMarkdown: string;
  readonly passVote: "pass" | "fail" | "abstain" | null;
  readonly importDedupHash: string;
  /** 历史评议一律保持 NULL：禁止把任何旧站账号绑定到评议行。 */
  readonly reviewerUserId: null;
  readonly publishedDateLabel: string | null;
  readonly secondsCount: number;
}

export interface BundleReviewPostscript {
  readonly id: string;
  readonly reviewId: string;
  readonly legacySourceId: string;
  readonly displayAlias: string;
  readonly contentText: string;
  readonly isWorkAuthor: 0 | 1;
  readonly createdAt: string;
}

export interface BundleRedirect {
  readonly oldPath: string;
  readonly newPath: string;
  readonly statusCode: 301;
}

export interface BundleMedia {
  readonly id: string;
  readonly legacySourceId: string;
  readonly ownerType: "work";
  readonly ownerId: string;
  readonly fileName: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly scope: "published";
  readonly isBright: boolean;
  /** 相对 bundle 根目录：`media/<sha256>.<ext>`。 */
  readonly bundlePath: string;
}

export type LiteraryClockPrecision = "exact" | "shichen" | "period";

export type LiteraryClockPeriod =
  "late_night" | "dawn" | "morning" | "late_morning" | "noon" | "afternoon" | "dusk" | "evening";

export interface LiteraryClockEntry {
  readonly workId: string;
  readonly workSlug: string;
  readonly workTitle: string;
  readonly authorDisplayText: string | null;
  readonly quoteBefore: string;
  readonly matchedTimePhrase: string;
  readonly quoteAfter: string;
  /** 24 小时制 `HH:mm`。 */
  readonly time: string;
  /** 匹配精度：精确时刻 / 十二时辰 / 自然时段意象。 */
  readonly precision?: LiteraryClockPrecision;
  /** 所属自然时段，供未命中精确时刻时做零错配兜底。 */
  readonly period?: LiteraryClockPeriod;
  /** 未带上下午/凌晨前缀的 1–11 点短语，可在 12 小时制对应时刻同时命中。 */
  readonly twelveHour?: boolean;
}

export interface PiiReport {
  /** 高危（QQ/手机号/邮箱）残留数；验收必须为 0。 */
  readonly highRiskFindings: number;
  readonly lowRiskMasked: number;
  readonly findings: readonly {
    readonly sourceId: string;
    readonly kind: "qq" | "phone" | "email" | "real_name";
    readonly masked: string;
  }[];
}

export interface BundleDuplicateSelection {
  readonly sourceId: string;
  readonly canonicalSourceId: string;
  readonly eventId: string | null;
  readonly normalizedTitle: string;
  readonly contentHash: string;
  readonly reason:
    | "duplicate_title_marker"
    | "less_complete_content"
    | "less_complete_media"
    | "older_version"
    | "duplicate_title"
    | "duplicate_content_hash";
}

export interface BundleTitleDisambiguation {
  readonly sourceId: string;
  readonly eventId: string | null;
  readonly originalTitle: string;
  readonly displayTitle: string;
  readonly reason: "same_title_distinct_content" | "same_title_distinct_context";
}

export interface BundleSimilarTitleGroup {
  readonly similarity: number;
  readonly works: readonly {
    readonly sourceId: string;
    readonly eventId: string | null;
    readonly title: string;
  }[];
}

export interface BundleUnresolvedReview {
  readonly sourceId: string;
  readonly sheetName: string;
  readonly cellKey: string;
  readonly workTitle: string;
  readonly reason: "ambiguous_title" | "unmatched_title" | "no_target_review";
  /** 保留正文摘要与哈希，确保待裁决记录可审计且不丢真内容。 */
  readonly bodyExcerpt?: string;
  readonly bodyText?: string;
  readonly bodySha256?: string;
  readonly eventId?: string;
  readonly trackHint?: string | null;
  readonly candidateCount?: number;
  readonly candidateTitles?: readonly string[];
  readonly detail?: string;
}

export interface BundleManifest {
  readonly version: 1;
  readonly generatedAt: string;
  readonly sourceRootHash: string;
  readonly inventory: readonly InventoryEntry[];
  readonly events: readonly BundleEvent[];
  readonly authors: readonly BundleAuthor[];
  readonly works: readonly BundleWork[];
  readonly workAuthors: readonly BundleWorkAuthor[];
  readonly submissions: readonly BundleSubmission[];
  /**
   * 历史评议行（`--phase=reviews` 导入）。旧版 P3 bundle 不含该字段，
   * importer 以 `manifest.reviews ?? []` 兼容；新 bundle 一律写出数组。
   */
  readonly reviews?: readonly BundleReview[];
  readonly eventJudges?: readonly BundleEventJudge[];
  readonly reviewPostscripts?: readonly BundleReviewPostscript[];
  /** 同届归一标题重复组的确定性择一审计记录。 */
  readonly versionSelections?: readonly BundleDuplicateSelection[];
  /** 精确正文哈希跨届去重审计记录。 */
  readonly contentHashSelections?: readonly BundleDuplicateSelection[];
  /** 同标题但内容/来源上下文不同的保留作品展示名消歧记录。 */
  readonly titleDisambiguations?: readonly BundleTitleDisambiguation[];
  /** 近似标题仅报告，绝不自动删除。 */
  readonly similarTitleGroups?: readonly BundleSimilarTitleGroup[];
  /** 无法唯一映射到 submission 的历史评议，保留原文并记录待人工裁决。 */
  readonly unresolvedReviews?: readonly BundleUnresolvedReview[];
  readonly comments: readonly BundleComment[];
  readonly salonPosts: readonly BundleSalonPost[];
  readonly redirects: readonly BundleRedirect[];
  readonly media: readonly BundleMedia[];
  readonly literaryClock: readonly LiteraryClockEntry[];
  readonly pii: PiiReport;
  readonly skipped: readonly { readonly sourceId: string; readonly reason: SkipReason }[];
}

export interface ImportPhaseResult {
  readonly phase: "works" | "reviews";
  readonly inserted: Readonly<Record<string, number>>;
  readonly skipped: Readonly<Record<string, number>>;
}

export interface VerifyMigrationResult {
  readonly ok: boolean;
  readonly checks: readonly {
    readonly name: string;
    readonly ok: boolean;
    readonly detail: string;
  }[];
}
