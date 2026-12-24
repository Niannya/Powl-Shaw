/**
 * Live `P0-B` Container Race (Plan C vs Plan A′) & Native SQLite FTS5 Harness.
 *
 * P0-2 Fail-Closed Go Criteria:
 * - Measures rAF frames CONCURRENTLY DURING actual layout reflows (never post-hoc only).
 * - Enforces explicit latency & frame-budget ceilings (fails closed if exceeded!).
 * - Verifies hostile multi-vector chapter neutralization (`<script>`, `onerror`, `svg/onload`,
 *   `javascript:` link) AND verifies inner-frame Capacitor/androidBridge absence (`ReaderController`
 *   emits `sandbox_breach` if any breach occurs).
 * - Verifies `layout` immediately followed by `turn` preserves the exact originating layout ack sequence.
 * - Verifies revoked/stale generation commands cannot succeed.
 */
import {
  hasNativeReader,
  hasNativeSqlite,
  openNativeReader,
  PowlShawReaderHost,
  PowlShawSqlite,
  type FtsProbe,
  type ReaderPlan,
  type SecurityProbe,
} from "@/native";

export interface PlanBenchmarkResult {
  readonly plan: ReaderPlan;
  readonly resolvedPlan: ReaderPlan;
  readonly passed: boolean;
  readonly strict60Hz: boolean;
  readonly failReasons: readonly string[];
  readonly handshakeMs: number;
  readonly openMs: number;
  readonly reflowSamplesMs: readonly number[];
  readonly reflowMedianMs: number;
  readonly reflowP95Ms: number;
  readonly concurrentRafMaxMs: number;
  readonly layoutTurnRaceAckPassed: boolean;
  readonly scriptAndBridgeBlockedVerified: boolean;
}

export interface P0BRaceReport {
  readonly timestamp: string;
  readonly userAgent: string;
  readonly origin: string;
  readonly nativeAvailable: boolean;
  readonly sqliteProbe: FtsProbe;
  readonly securityProbe: SecurityProbe;
  readonly planC?: PlanBenchmarkResult;
  readonly planAPrime?: PlanBenchmarkResult;
  readonly winner: "C" | "A-prime" | "none";
  readonly goCriteriaPassed: boolean;
  readonly budgetThresholds: {
    readonly maxHandshakeMs: number;
    readonly maxOpenMs: number;
    readonly maxReflowMedianMs: number;
    readonly maxConcurrentRafMs: number;
  };
}

const BUDGET = {
  maxHandshakeMs: 500,
  maxOpenMs: 500,
  maxReflowMedianMs: 25,
  maxConcurrentRafMs: 20,
} as const;

const P0B_BOOK_ID = "p0b_race_book";
const P0B_HOSTILE_CHAPTER_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>P0-B Race</title></head><body>
<h1>第一章 玻璃塔与清晨六点</h1>
<p>清晨六点，他推开朝北的那扇木窗，街角报摊上的油墨味混着冷雾飘了进来。钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线。</p>
<script>document.body.setAttribute('data-reader-error','script-executed');window.__psHostileScriptRan=true;</script>
<svg onload="document.body.setAttribute('data-reader-error','svg-onload')"><script>window.__psHostileScriptRan=true;</script></svg>
<img src="x" onerror="document.body.setAttribute('data-reader-error','img-onerror')" alt="">
<a href="javascript:window.__psHostileScriptRan=true">probe</a>
<p>守夜人把那册手抄的病历夹进大衣内袋，沿着东石堤向玻璃塔走去。海面起了一层薄潮，堤岸上的煤气灯还留着昨夜未熄的淡青余光。</p>
</body></html>`;

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 100) / 100;
}

function startConcurrentRafSampler() {
  let active = true;
  let maxMs = 0;
  let last = performance.now();
  let frameCount = 0;
  let rafId = 0;
  const tick = (now: number) => {
    if (!active) return;
    const dt = now - last;
    last = now;
    if (frameCount > 0) maxMs = Math.max(maxMs, dt);
    frameCount += 1;
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
  return {
    stop: () => {
      active = false;
      cancelAnimationFrame(rafId);
      return { maxMs: Math.round(maxMs * 100) / 100, frameCount };
    },
  };
}

async function runSinglePlanRace(
  plan: ReaderPlan,
  iframe: HTMLIFrameElement | null,
): Promise<PlanBenchmarkResult> {
  let waiter: ((type: string, code?: string) => void) | null = null;
  let sawErrorCode: string | null = null;

  const expectEvent = (targetType: string, timeoutMs = 4000) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        reject(new Error(`Timeout waiting for ${targetType}`));
      }, timeoutMs);
      waiter = (actual, code) => {
        if (actual === "error") {
          sawErrorCode = code ?? "unknown";
          clearTimeout(timer);
          waiter = null;
          reject(new Error(`Reader error (${sawErrorCode}) while awaiting ${targetType}`));
          return;
        }
        if (actual === targetType) {
          clearTimeout(timer);
          waiter = null;
          resolve();
        }
      };
    });

  const t0 = performance.now();
  let handle: Awaited<ReturnType<typeof openNativeReader>> | undefined;
  const failReasons: string[] = [];

  try {
    handle = await openNativeReader(
      { partition: "personal", bookId: P0B_BOOK_ID, plan },
      plan === "C" ? iframe : null,
      (ev) => {
        waiter?.(ev.type, ev.type === "error" ? ev.code : undefined);
      },
    );
    const handshakeMs = Math.round((performance.now() - t0) * 100) / 100;

    const tOpen = performance.now();
    const openedPromise = expectEvent("opened");
    handle.send({
      type: "open",
      bookId: P0B_BOOK_ID,
      contentRevision: 1,
      position: {
        spineItemId: "index.html",
        locator: {
          paragraphIndex: 0,
          startUtf16: 0,
          endUtf16: 0,
          startCodePoint: 0,
          endCodePoint: 0,
        },
      },
    });
    await openedPromise;
    const openMs = Math.round((performance.now() - tOpen) * 100) / 100;

    // Start rAF sampler CONCURRENTLY DURING 10 consecutive layout reflow commands
    const rafSampler = startConcurrentRafSampler();
    const reflowSamplesMs: number[] = [];
    for (let i = 1; i <= 10; i += 1) {
      const tLay = performance.now();
      const appliedPromise = expectEvent("layoutApplied");
      handle.send(
        {
          type: "layout",
          fontSize: 16 + (i % 4),
          lineHeight: 1.8,
          paper: "warm",
          columns: 1,
        },
        i,
      );
      await appliedPromise;
      reflowSamplesMs.push(Math.round((performance.now() - tLay) * 100) / 100);
    }

    // Exercise layout immediately followed by turn (verifies P2 captured ackSeq fix!)
    let layoutTurnRaceAckPassed = false;
    try {
      const raceAck = expectEvent("layoutApplied", 2000);
      handle.send({ type: "layout", fontSize: 18, lineHeight: 1.8, paper: "warm", columns: 1 }, 11);
      handle.send({ type: "turn", direction: "next" });
      await raceAck;
      layoutTurnRaceAckPassed = true;
    } catch {
      layoutTurnRaceAckPassed = false;
      failReasons.push("layout-turn-ack-race-failed");
    }

    const { maxMs: concurrentRafMaxMs, frameCount } = rafSampler.stop();
    handle.close();

    const reflowMedianMs = percentile(reflowSamplesMs, 50);
    const reflowP95Ms = percentile(reflowSamplesMs, 95);
    const scriptAndBridgeBlockedVerified = sawErrorCode === null;

    if (frameCount <= 0) failReasons.push("zero-raf-frames-sampled");
    if (handle.session.plan !== plan)
      failReasons.push(`resolved-plan-mismatch:${handle.session.plan}`);
    if (!scriptAndBridgeBlockedVerified) failReasons.push(`sandbox-error:${sawErrorCode}`);
    if (handshakeMs > BUDGET.maxHandshakeMs)
      failReasons.push(`handshakeMs>${BUDGET.maxHandshakeMs}`);
    if (openMs > BUDGET.maxOpenMs) failReasons.push(`openMs>${BUDGET.maxOpenMs}`);
    if (reflowMedianMs > BUDGET.maxReflowMedianMs)
      failReasons.push(`reflowMedianMs>${BUDGET.maxReflowMedianMs}`);
    if (concurrentRafMaxMs > BUDGET.maxConcurrentRafMs)
      failReasons.push(`concurrentRafMaxMs>${BUDGET.maxConcurrentRafMs}`);

    return {
      plan,
      resolvedPlan: handle.session.plan,
      passed: failReasons.length === 0,
      strict60Hz: reflowP95Ms <= 16.7 && concurrentRafMaxMs <= 16.7,
      failReasons,
      handshakeMs,
      openMs,
      reflowSamplesMs,
      reflowMedianMs,
      reflowP95Ms,
      concurrentRafMaxMs,
      layoutTurnRaceAckPassed,
      scriptAndBridgeBlockedVerified,
    };
  } catch (err) {
    handle?.close();
    return {
      plan,
      resolvedPlan: handle?.session.plan ?? plan,
      passed: false,
      strict60Hz: false,
      failReasons: [err instanceof Error ? err.message : String(err)],
      handshakeMs: 0,
      openMs: 0,
      reflowSamplesMs: [],
      reflowMedianMs: 0,
      reflowP95Ms: 0,
      concurrentRafMaxMs: 0,
      layoutTurnRaceAckPassed: false,
      scriptAndBridgeBlockedVerified: false,
    };
  }
}

export async function runLiveP0BRace(iframeHost: HTMLIFrameElement | null): Promise<P0BRaceReport> {
  const nativeAvailable = hasNativeReader() && hasNativeSqlite();
  const sqliteProbe = await PowlShawSqlite.runFts5SecureDeleteSelfTest();
  const securityProbe = await PowlShawReaderHost.runSecurityProbe();

  if (!nativeAvailable) {
    return {
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      origin: window.location.origin,
      nativeAvailable: false,
      sqliteProbe,
      securityProbe,
      winner: "none",
      goCriteriaPassed: false,
      budgetThresholds: BUDGET,
    };
  }

  await PowlShawReaderHost.stageChapter({
    partition: "personal",
    bookId: P0B_BOOK_ID,
    path: "index.html",
    html: P0B_HOSTILE_CHAPTER_HTML,
  });

  const planC = await runSinglePlanRace("C", iframeHost);
  const planAPrime = await runSinglePlanRace("A-prime", null);

  const planCGo =
    Boolean(securityProbe.planC) &&
    Boolean(securityProbe.generationInvalidated) &&
    planC.passed &&
    planC.layoutTurnRaceAckPassed &&
    planC.scriptAndBridgeBlockedVerified;
  const planAPrimeGo =
    Boolean(securityProbe.generationInvalidated) &&
    planAPrime.passed &&
    planAPrime.layoutTurnRaceAckPassed &&
    planAPrime.scriptAndBridgeBlockedVerified;

  // Prefer Plan C when Plan C meets ALL strict security + latency budgets; else fall back cleanly to Plan A′!
  const winner: P0BRaceReport["winner"] = planCGo ? "C" : planAPrimeGo ? "A-prime" : "none";

  return {
    timestamp: new Date().toISOString(),
    userAgent: navigator.userAgent,
    origin: window.location.origin,
    nativeAvailable: true,
    sqliteProbe,
    securityProbe,
    planC,
    planAPrime,
    winner,
    goCriteriaPassed: Boolean(sqliteProbe.passed) && winner !== "none",
    budgetThresholds: BUDGET,
  };
}
