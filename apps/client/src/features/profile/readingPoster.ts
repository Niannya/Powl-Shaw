import { duration, twoDigits, type ReadingArchive } from "./readingArchive";

export const templates = [
  ["washi", "素纸刊页"],
  ["inkstone", "墨砚夜读"],
  ["seasonal", "季节藏书笺"],
] as const;
export type Template = (typeof templates)[number][0];
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

const palettes = {
  washi: {
    paper: "#f7f6f3",
    ink: "#221e19",
    accent: "#9e2a22",
    line: "#c8bfb0",
    wash: ["#eeeae2", "#f2d8d0", "#e7aca1", "#cf8276"],
  },
  inkstone: {
    paper: "#161719",
    ink: "#f4eee1",
    accent: "#ffa698",
    line: "#635d56",
    wash: ["#28292c", "#492e30", "#69373b", "#8a4241"],
  },
  seasonal: {
    paper: "#faf4e5",
    ink: "#233a33",
    accent: "#9d3527",
    line: "#abb3a1",
    wash: ["#eee9d7", "#efd3ba", "#e7ab89", "#d98a70"],
  },
};

// Use the same surface for the preview and the saved file.
export function drawPoster(
  canvas: HTMLCanvasElement,
  archive: ReadingArchive,
  theme: Template,
  showTitles = false,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error();
  const { paper, ink, accent, line, wash } = palettes[theme];
  const night = theme === "inkstone",
    seasonal = theme === "seasonal";
  // On light paper the darkest calendar wash needs ink for the small marks.
  const marker = (tier: number) => (tier === 3 && !night ? ink : accent);
  const month = archive.period.scope === "month";
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  const latin = '"Newsreader", Georgia, serif';
  const serif = '"Noto Serif SC", "Source Han Serif SC", serif';
  const ui =
    canvas.ownerDocument?.defaultView
      ?.getComputedStyle(canvas)
      .getPropertyValue("--font-ui")
      .trim() || "sans-serif";
  const mono = `"JetBrains Mono", ${ui}, monospace`;
  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    color = ink,
    align: CanvasTextAlign = "left",
    family = serif,
    width = 740,
  ) {
    ctx!.fillStyle = color;
    ctx!.font = `500 ${size}px ${family}`;
    ctx!.textAlign = align;
    let label = value;
    if (family !== mono && ctx!.measureText(value).width > width) {
      const chars = Array.from(value);
      let low = 0,
        high = chars.length;
      while (low < high) {
        const mid = Math.ceil((high + low) / 2);
        if (ctx!.measureText(chars.slice(0, mid).join("") + "…").width <= width) low = mid;
        else high = mid - 1;
      }
      label = chars.slice(0, low).join("") + "…";
    }
    ctx!.fillText(label, x, y, width);
  }
  function rect(x: number, y: number, w: number, h: number, color: string) {
    ctx!.fillStyle = color;
    ctx!.fillRect(x, y, w, h);
  }
  function dot(x: number, y: number, r: number, color: string) {
    ctx!.beginPath();
    ctx!.arc(x, y, r, 0, Math.PI * 2);
    ctx!.fillStyle = color;
    ctx!.fill();
  }
  rect(0, 0, 840, 1120, paper);
  if (night) {
    for (let i = 0; i < 23; i++)
      dot(550 + ((i * 97) % 230), 44 + ((i * 43) % 134), i % 4 === 0 ? 2 : 1, line);
    dot(686, 110, 57, ink);
    dot(666, 94, 53, paper);
  } else if (seasonal) {
    ctx.strokeStyle = line;
    ctx.strokeRect(24, 24, 792, 1072);
    rect(713, 24, 49, 144, accent);
    const season = month
      ? ["冬", "春", "夏", "秋", "冬"][Math.floor(archive.period.month / 3)]
      : "藏";
    text(season ?? "藏", 738, 93, 25, paper, "center");
    text("笺", 738, 132, 25, paper, "center");
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.ellipse(630, 121, 38, 9, (i * Math.PI) / 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else {
    rect(64, 49, 712, 2, ink);
    rect(64, 56, 712, 1, line);
    rect(700, 95, 70, 70, accent);
    text("阅", 735, 145, 39, paper, "center");
  }
  text(
    night ? "NIGHT   /   READING" : seasonal ? "SEASONS   /   LIBRARY" : "POWLSHAW   /   READING",
    65,
    98,
    21,
    accent,
    "left",
    latin,
  );
  text(archive.title, 64, 169, 52);
  rect(64, 205, 712, 1, line);
  const metrics = [
    ["阅读时长", duration(archive.minutes)],
    ["阅读天数", `${archive.activeDays} 天`],
    ["读过的书", `${archive.ranking.length} 本`],
  ] as const;
  metrics.forEach(([label, value], i) => {
    const x = 64 + ((i + 0.5) * 712) / metrics.length;
    text(label, x, 258, 22, accent, "center", ui);
    text(value, x, 313, value.length > 10 ? 26 : 33, ink, "center", mono, 224);
  });
  rect(64, 351, 712, 1, line);
  // The seasonal bookplate places the optional ranking above the calendar.
  const calendarY = seasonal ? 687 : 395;
  const bandY = seasonal ? 401 : 800;
  text(
    month ? "阅读日历" : archive.period.scope === "year" ? "每月阅读天数" : "历年同月阅读天数",
    64,
    calendarY,
    25,
  );
  if (month) {
    weekdays.forEach((d, i) => text(d, 114 + i * 102, calendarY + 45, 19, accent, "center", ui));
    archive.cells.forEach((cell) => {
      const index = archive.firstWeekday + cell.day - 1;
      const x = 114 + (index % 7) * 102,
        y = calendarY + 80 + Math.floor(index / 7) * 45;
      if (cell.tier > 0) rect(x - 35, y - 21, 70, 39, wash[cell.tier]!);
      text(String(cell.day), x, y + 8, 22, ink, "center", latin);
      if (cell.tier >= 2) dot(x + 24, y - 12, 3, marker(cell.tier));
      if (cell.tier === 3) dot(x + 15, y - 12, 3, marker(cell.tier));
    });
  } else {
    const peak = Math.max(1, ...archive.months.map((m) => m.days));
    archive.months.forEach((m) => {
      const x = 118 + ((m.number - 1) % 6) * 120,
        y = calendarY + 106 + Math.floor((m.number - 1) / 6) * 146;
      const tier = Math.ceil((m.days / peak) * 3);
      rect(x - 49, y - 58, 98, 112, wash[tier]!);
      text(`${m.number} 月`, x, y - 17, 18, ink, "center", ui);
      text(String(m.days), x, y + 27, 32, ink, "center", mono, 88);
      if (m.days) dot(x + 34, y - 43, 3, marker(tier));
    });
  }
  if (showTitles) {
    text("常读书目", 64, bandY, 25);
    if (!archive.ranking.length) text("这段时间还没有记录书名", 64, bandY + 76, 22);
    archive.ranking.slice(0, 3).forEach((book, i) => {
      const y = bandY + 58 + i * 59;
      rect(64, y - 36, 712, 1, line);
      text(twoDigits(i + 1), 64, y, 23, accent, "left", latin);
      text(book.title, 127, y, 25, ink, "left", serif, 503);
      text(`${book.days} 天`, 776, y, 21, ink, "right", mono);
    });
  } else if (!archive.activeDays) {
    const empty = archive.minutes ? "还没有按天记录的阅读数据" : "这段时间还没有阅读记录";
    text(empty, 420, bandY + 94, 22, ink, "center", ui);
  } else {
    const totals = month ? weekdays.map(() => 0) : archive.months.map((m) => m.days);
    if (month) {
      for (const { day, minutes } of archive.cells) {
        const weekday = (archive.firstWeekday + day - 1) % 7;
        totals[weekday] = (totals[weekday] ?? 0) + minutes;
      }
    }
    const heading = month
      ? "周几读得多"
      : archive.period.scope === "all"
        ? "历年同月合计"
        : "各月阅读";
    text(heading, 64, bandY, 25);
    text(month ? "累计时长（分钟）" : "阅读天数", 776, bandY, 19, ink, "right", ui);
    const peak = Math.max(1, ...totals);
    const baseline = bandY + 145;
    const barHeight = 74;
    rect(64, baseline, 712, 1, line);
    totals.forEach((value, i) => {
      const x = month ? 114 + i * 102 : 90 + i * 60;
      const color = value === peak ? accent : ink;
      const height = Math.max(2, Math.round((value / peak) * barHeight));
      if (value || month)
        text(String(value), x, bandY + 48, 21, color, "center", mono, month ? 92 : 54);
      rect(x - 0.5, baseline - barHeight, 1, barHeight, line);
      if (value) rect(x - 1, baseline - height, 2, height, color);
      if (value === peak) dot(x, baseline - height, 4, accent);
      const label = month ? `周${weekdays[i]}` : `${i + 1}月`;
      text(label, x, baseline + 34, 19, color, "center", ui);
    });
  }
  rect(64, 1034, 712, 1, line);
  text("POWLSHAW    ·    EST. 2017", 64, 1072, 19, ink, "left", latin);
  text("破晓   /   阅读报告", 776, 1072, 19, accent, "right", ui);
}
