import { useEffect, type RefObject } from "react";

type Metrics = Pick<
  TextMetrics,
  | "fontBoundingBoxAscent"
  | "fontBoundingBoxDescent"
  | "actualBoundingBoxAscent"
  | "actualBoundingBoxDescent"
>;

/** 字框中心到字形中心的距离，向下为正，单位为字号。 */
export function markShift(m: Metrics, size: number) {
  const box = m.fontBoundingBoxAscent - m.fontBoundingBoxDescent;
  const ink = m.actualBoundingBoxAscent - m.actualBoundingBoxDescent;
  const shift = (box - ink) / 2 / size;
  return Number.isFinite(shift) ? Math.max(-0.3, Math.min(0.3, shift)) : 0;
}

/** 各字体的字框高低不一，按当前字体实测，让划线底色以字形为中心。只影响背景，不触发排版。 */
export function useMarkShift(track: RefObject<HTMLElement | null>, fontFamily: string) {
  useEffect(() => {
    const el = track.current;
    const canvas = document.createElement("canvas").getContext("2d");
    if (!el || !canvas) return;
    let live = true;
    const measure = () => {
      if (!live) return;
      const { fontWeight, fontFamily: family } = getComputedStyle(el);
      canvas.font = `${fontWeight} 100px ${family}`;
      const shift = markShift(canvas.measureText("国"), 100);
      el.style.setProperty("--mark-shift", `${shift.toFixed(3)}em`);
    };
    measure();
    // 字体按需载入，到位后再量一次
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      live = false;
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [track, fontFamily]);
}
