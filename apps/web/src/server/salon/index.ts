/**
 * P6 讨论室服务端集成 barrel（08 §MT-P6-07）。
 *
 * 只做**显式具名导出**，禁止 `export *`：引用解析、微匣、引文门禁、通知、
 * 写入口、读模型与 `/lab` 静态总厅分属六个模块，`export *` 会把同名类型
 * （`SalonReferenceResolveOptions`、`loadSalonWorkMicroCards`）摊成二义性重名。
 * 路由与测试一律从这里取公共 API，模块内部文件不再被跨目录直接导入。
 */

// ---------------------------------------------------------------------------
// MT-P6-01 引用解析（salon/references.ts）
// ---------------------------------------------------------------------------
export {
  SALON_REFERENCE_MAX,
  extractSalonReferenceMentions,
  resolveSalonReferences,
  extractAndResolveSalonReferences,
  serializeSalonReferenceIds,
  parseSalonReferenceIds,
} from "./references";
export type { SalonReferenceMention, ResolvedSalonReference } from "./references";

// ---------------------------------------------------------------------------
// MT-P6-01 朱砂作品微匣（salon/microcards.ts）
// 引用解析模块与微匣共享同一份可见性口径类型，统一从 microcards 导出。
// ---------------------------------------------------------------------------
export {
  loadSalonWorkMicroCards,
  normalizeMicroCardWorkIds,
  resolveSalonWorkByline,
} from "./microcards";
export type { SalonReferenceResolveOptions } from "./microcards";

// ---------------------------------------------------------------------------
// MT-P6-02 引文可见性门禁（salon/quotes.ts）
// ---------------------------------------------------------------------------
export {
  SALON_QUOTE_ANONYMOUS_BYLINE,
  SALON_QUOTE_BYLINE_SEPARATOR,
  resolveSalonQuoteSource,
  loadSalonQuoteSourcesByWorkIds,
} from "./quotes";
export type { SalonQuoteErrorCode, SalonQuoteResolution, ResolvedSalonQuote } from "./quotes";

// ---------------------------------------------------------------------------
// MT-P6-03 回复通知 + D22 级联（salon/notify.ts）
// ---------------------------------------------------------------------------
export { SALON_NOTIFICATION_EXCERPT_MAX, insertSalonReplyNotification } from "./notify";
export type { InsertSalonReplyNotificationInput } from "./notify";

// ---------------------------------------------------------------------------
// MT-P6-05 写入口与命名动作限流（salon/write.ts）
// ---------------------------------------------------------------------------
export {
  SALON_EDIT_WINDOW_MS,
  SALON_REPLY_MAX_LENGTH,
  salonReplyInputSchema,
  createSalonPost,
  updateSalonPost,
  deleteSalonPost,
  createSalonReply,
  deleteSalonReply,
} from "./write";
export type {
  SalonWriteErrorCode,
  SalonWriteFailure,
  CreateSalonPostResult,
  UpdateSalonPostResult,
  DeleteSalonPostResult,
  CreateSalonReplyResult,
  DeleteSalonReplyResult,
  SalonReplyInput,
  SalonReplyParseResult,
  CreateSalonPostParams,
  UpdateSalonPostParams,
  DeleteSalonPostParams,
  CreateSalonReplyParams,
  DeleteSalonReplyParams,
} from "./write";

// ---------------------------------------------------------------------------
// MT-P6-06 读模型：门廊 / notes / threads / 详情（queries/salon.ts）
// ---------------------------------------------------------------------------
export {
  loadSalonPortalView,
  loadSalonNotesView,
  loadSalonThreadsView,
  loadSalonThreadDetailView,
  getSalonPortalView,
  getSalonNotesView,
  getSalonThreadsView,
} from "../queries/salon";

// ---------------------------------------------------------------------------
// MT-P6-01 合订本触发与卷册装配（salon/anthology.ts）
// ---------------------------------------------------------------------------
export {
  SALON_ANTHOLOGY_MIN_WORKS,
  shouldOfferSalonAnthology,
  loadSalonThreadAnthologyBundle,
} from "./anthology";
export type { AnthologyWorkDto, SalonThreadAnthologyBundle } from "./anthology";

// ---------------------------------------------------------------------------
// MT-P6-04 `/lab` 纯静态总厅（queries/lab.ts，D73 零 DB）
// ---------------------------------------------------------------------------
export { buildLabHallView, getLabHallViewCached } from "../queries/lab";
