// Coffer × 飞书式图表主题层：把「卡片 / 轴 / 网格 / 标签 / 提示」拆成一组可替换的
// 语义 token，VChart 只作为无样式渲染内核使用。换配色或换图表库时，主题层不用动。
// 价值取向与 Coffer 主界面一致：中性深色、轻网格、克制用色，但图表数据本身保留
// 可区分的语义色；主按钮白底深字的口径不受影响（那不是图表 token）。

export interface ChartThemeTokens {
  dark: boolean;
  /** 图表卡片容器 */
  cardBg: string;
  cardBorder: string;
  cardShadow: string;
  cardRadius: number;
  titleColor: string;
  subtitleColor: string;
  /** 图表内文字与线条 */
  axisLabel: string;
  axisLine: string;
  grid: string;
  valueLabel: string;
  legend: string;
  /** 系列色板（按顺序循环） */
  palette: string[];
  /** 悬停提示（VChart tooltip 会在后面接入时使用；此处先保留 token） */
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
}

const DARK: ChartThemeTokens = {
  dark: true,
  cardBg: "#171717",
  cardBorder: "rgba(255, 255, 255, 0.085)",
  cardShadow: "0 10px 28px rgba(0, 0, 0, 0.35)",
  cardRadius: 12,
  titleColor: "#ededed",
  subtitleColor: "#8c8c8c",
  axisLabel: "#8d8d8d",
  axisLine: "rgba(255, 255, 255, 0.12)",
  grid: "rgba(255, 255, 255, 0.065)",
  valueLabel: "#d4d4d4",
  legend: "#b0b0b0",
  palette: ["#5a8dee", "#2ec7b7", "#f2b24a", "#ef6c7a", "#978bff", "#5fc182", "#e18bd5", "#4dc0e3"],
  tooltipBg: "#1f1f1f",
  tooltipBorder: "rgba(255, 255, 255, 0.14)",
  tooltipText: "#ededed",
};

const LIGHT: ChartThemeTokens = {
  dark: false,
  cardBg: "#ffffff",
  cardBorder: "rgba(15, 23, 42, 0.09)",
  cardShadow: "0 8px 24px rgba(15, 23, 42, 0.08)",
  cardRadius: 12,
  titleColor: "#1f2329",
  subtitleColor: "#8a9099",
  axisLabel: "#8a9099",
  axisLine: "rgba(15, 23, 42, 0.12)",
  grid: "rgba(15, 23, 42, 0.075)",
  valueLabel: "#3a3f47",
  legend: "#5a6069",
  palette: ["#3370ff", "#14c9c9", "#ffb400", "#f56c6c", "#8b7cf6", "#52b788", "#e879c7", "#3fb6d9"],
  tooltipBg: "#ffffff",
  tooltipBorder: "rgba(15, 23, 42, 0.1)",
  tooltipText: "#1f2329",
};

export function getChartTheme(dark: boolean): ChartThemeTokens {
  return dark ? DARK : LIGHT;
}

/** 轴刻度用紧凑中文数字：20000 → 2万，6500 → 6,500 */
export function formatCompactNumber(v: number): string {
  if (!Number.isFinite(v)) return "";
  const abs = Math.abs(v);
  if (abs >= 100000000) {
    const w = v / 100000000;
    return `${trimZero(w)}亿`;
  }
  if (abs >= 10000) {
    const w = v / 10000;
    return `${trimZero(w)}万`;
  }
  return trimZero(v) === String(v) ? Math.round(v).toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** 数据标签 / tooltip 的完整数字：35680 → 35,680 */
export function formatFullNumber(v: number): string {
  if (!Number.isFinite(v)) return "";
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function trimZero(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(2)));
}
