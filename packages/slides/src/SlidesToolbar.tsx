/**
 * KB 幻灯片·飞书式编辑器 chrome(精简档专用,自绘)。
 *
 * 布局契约(对照飞书官方编辑器,owner 0916 定稿):
 *   [左栏: ＋新建幻灯片(含版式)] [中段工具栏: 插入+格式开关+撤销恢复+缩放] [右栏上下文面板]
 * 右栏上下文:选中元素 → 文字/形状/图片属性;未选中 → 幻灯片背景(应用到全部)。
 * 全部走内核公开 API(handle + aiBridge),不改内核。插入/改属性一律用
 * 「纯函数 updater」(返回新对象图)——原地 mutate 克隆会导致画布不重绘。
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Dropdown, Input, InputNumber, Select, Tooltip, message } from "./ui";
import {
  BarChartOutlined,
  BoldOutlined,
  CheckOutlined,
  ClearOutlined,
  DownOutlined,
  EditOutlined,
  FontSizeOutlined,
  HighlightOutlined,
  ItalicOutlined,
  MinusOutlined,
  PictureOutlined,
  PlusOutlined,
  RedoOutlined,
  StrikethroughOutlined,
  TableOutlined,
  UnderlineOutlined,
  UndoOutlined,
  VideoCameraOutlined,
} from "./icons";
import {
  buildSlideTemplateSlide,
  createDefaultChartElement,
  createShapeElement,
  createTextElement,
  SLIDE_TEMPLATES,
} from "pptx-react-viewer";
import type { InsertChartKind, PowerPointViewerHandle, SlideTemplateId } from "pptx-react-viewer";

import {
  applyThemeDecorationsIdempotent,
  layoutOfSlide,
  inferSlideLayout,
  SLIDE_THEMES,
  themeById,
} from "./ppt/pptxThemes";
import { applyBackgroundBoard, boardOfSlide } from "./ppt/backgroundBoards";
import type { LintSlide } from "./ppt/pptxLint";
import { fileToDataUri, searchImageAsDataUri } from "./ppt/imageFetch";
import { switchSlideLayout } from "./ppt/pptxLayoutSwitch";
import { SlidesLayoutPicker } from "./SlidesLayoutPicker";
import { SlidesBackgroundFill, fillToHistoryEntry, readSlideFill } from "./SlidesBackgroundFill";

import { translateViewerKey } from "./i18n";

const FONT_FAMILIES = ["Calibri", "微软雅黑", "Arial", "宋体", "黑体"];

/** 内核 slides 模型坐标 = CSS px(96dpi):dist 解析 EMU÷9525→px、导出 px×9525→EMU,
    内核 AI 提示词原文 "Coordinates and sizes are in CSS pixels"。入参英寸 → px */
const px = (inch: number) => Math.round(inch * 96);

/** 页面原生尺寸(vendor dist 定值;升级 vendor 需复核) */
const PAGE_W = 1280;

/** 飞书面板同款常用色板 */
/** 演示级低饱和快捷色:中性色 + 莫兰迪彩调(owner 0919 裁定弃高饱和 UI 色) */
const COLOR_PRESETS = [
  "#FFFFFF",
  "#F5F1E8",
  "#E8ECEF",
  "#2B2B2B",
  "#595959",
  "#8B6F47",
  "#4E7A6A",
  "#5B6E8C",
  "#9C4A3C",
  "#A67B2E",
  "#6B4E71",
  "#3E7E96",
];

/** 内核版式 id → 中文(内核 nameKey 走英文回退) */
const LAYOUT_ZH: Record<SlideTemplateId, string> = {
  title: "标题页",
  titleAndContent: "标题+内容",
  sectionHeader: "章节页",
  agenda: "目录",
  twoContent: "两栏内容",
  comparison: "对比",
  quote: "引言",
  timeline: "时间线",
  keyMetrics: "关键指标",
  titleOnly: "仅标题",
  blank: "空白页",
  closing: "结束页",
};

type AnyElement = NonNullable<ReturnType<PowerPointViewerHandle["getElementById"]>>;

/** 内核 DrawingTool 的 host 侧镜像(内核包面未导出该类型;UI 契约 5 值稳定) */
export type KbDrawTool = "select" | "pen" | "highlighter" | "eraser" | "freeform";

/** 精简档图表菜单(6 常用型;ChartEx 另 7 型留在专业档) */
const CHART_KINDS: Array<{ id: InsertChartKind; label: string }> = [
  { id: "column", label: "柱形图" },
  { id: "bar", label: "条形图" },
  { id: "line", label: "折线图" },
  { id: "pie", label: "饼图" },
  { id: "doughnut", label: "圆环图" },
  { id: "area", label: "面积图" },
];

/** 墨迹快彩色板(白墨在白画布上不可见,不入列) */
const INK_COLORS = [
  "#000000",
  "#E03131",
  "#1971C2",
  "#2F9E44",
  "#F08C00",
  "#9C36B5",
  "#C2255C",
  "#868E96",
];

/** 墨迹粗细档 */
const INK_WIDTHS: Array<{ v: number; label: string }> = [
  { v: 2, label: "细 · 2px" },
  { v: 4, label: "中 · 4px" },
  { v: 6, label: "粗 · 6px" },
  { v: 10, label: "特粗 · 10px" },
];

interface KbSlidesChromeProps {
  handleRef: React.RefObject<PowerPointViewerHandle | null>;
  /** 任何会改动内容的操作后回调(触发宿主自动保存排程) */
  onChanged: () => void;
  /** 内核当前画笔工具(onActiveToolChange 同步;undefined = 旧版内核,绘图钮退隐藏) */
  drawTool?: KbDrawTool;
}

function getBridge(handleRef: React.RefObject<PowerPointViewerHandle | null>) {
  return handleRef.current?.getAiBridge?.();
}

/** 选中元素文本样式(解析稿在 textStyle,SDK 稿是平铺字段) */
function readTextStyle(el: AnyElement): Record<string, unknown> {
  const ts = (el as unknown as { textStyle?: Record<string, unknown> }).textStyle;
  return (ts ?? (el as unknown as Record<string, unknown>)) as Record<string, unknown>;
}

/* ── 视觉原语 ─────────────────────────────────────────── */

function useHoverBtnStyle() {
  return React.useCallback(
    (
      e: React.MouseEvent<HTMLButtonElement>,
      mode: "enter" | "leave",
      opts: { disabled?: boolean; offColor?: string } = {},
    ) => {
      const el = e.currentTarget;
      if (mode === "enter" && !opts.disabled) {
        el.style.background = "var(--pptx-accent)";
        el.style.color = "var(--pptx-primary)";
      } else {
        el.style.background = "transparent";
        el.style.color = opts.offColor || "var(--pptx-foreground)";
      }
    },
    [],
  );
}

/** 飞书式插入大按钮:icon 上、文字下,竖排 */
function BigInsertButton({
  icon,
  label,
  onClick,
  testid,
  disabled = false,
  active = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  testid?: string;
  disabled?: boolean;
  /** 常亮选中态(如画笔已 arm);hover 让位于它 */
  active?: boolean;
}) {
  const hover = useHoverBtnStyle();
  return (
    <Tooltip title={label} placement="bottom">
      <button
        type="button"
        data-testid={testid}
        aria-pressed={active || undefined}
        disabled={disabled}
        onClick={onClick}
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 1,
          width: 46,
          height: 40,
          border: "none",
          borderRadius: 6,
          background: active ? "var(--pptx-accent)" : "transparent",
          color: disabled
            ? "var(--pptx-muted-foreground)"
            : active
              ? "var(--pptx-primary)"
              : "var(--pptx-foreground)",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.5 : 1,
        }}
        onMouseEnter={(e) => hover(e, "enter", { disabled })}
        onMouseLeave={(e) => {
          if (active) {
            e.currentTarget.style.background = "var(--pptx-accent)";
            e.currentTarget.style.color = "var(--pptx-primary)";
          } else {
            hover(e, "leave", {
              disabled,
              offColor: disabled ? "var(--pptx-muted-foreground)" : undefined,
            });
          }
        }}
      >
        <span style={{ fontSize: 16, lineHeight: 1 }}>{icon}</span>
        <span style={{ fontSize: 11, lineHeight: 1 }}>{label}</span>
      </button>
    </Tooltip>
  );
}

/* ── 左栏顶:＋新建幻灯片(空白 + 12 内核版式 + 页操作) ── */

/** 版式插入(独立导出):幽灵尾项丢了菜单后,▼「新建幻灯片▾」复用同一逻辑 */
export function insertSlideByTemplate(
  h: PowerPointViewerHandle,
  templateId: SlideTemplateId,
  onChanged: () => void,
): void {
  {
    const bridge = h.getAiBridge?.();
    if (!bridge) {
      h.addSlide();
      return;
    }
    const idx = h.getActiveSlideIndex();
    const slide = buildSlideTemplateSlide(
      templateId,
      `kb-tpl-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
      idx + 2,
      {
        slideWidth: PAGE_W,
        slideHeight: 720,
        translate: (key: string) => translateViewerKey(key),
      },
    );
    (slide as { name?: string }).name = `kb-layout:${templateId}`;
    bridge.applySlidesUpdate(
      (slides) => [...slides.slice(0, idx + 1), slide, ...slides.slice(idx + 1)],
      `新建${LAYOUT_ZH[templateId] ?? templateId}`,
    );
    h.goTo(idx + 1);
    onChanged();
  }
}

export function kbSlidesLayoutMenuItems(onPick: (templateId: SlideTemplateId) => void) {
  return SLIDE_TEMPLATES.filter((t) => t.id !== "blank").map((t) => ({
    key: `layout:${t.id}`,
    label: LAYOUT_ZH[t.id] ?? t.id,
    onClick: () => onPick(t.id),
  }));
}

export function SlidesNewSlideButton({ handleRef, onChanged }: KbSlidesChromeProps) {
  const insertLayout = useCallback(
    (h: PowerPointViewerHandle, templateId: SlideTemplateId) => {
      const bridge = h.getAiBridge?.();
      if (!bridge) {
        h.addSlide();
        return;
      }
      const idx = h.getActiveSlideIndex();
      const slide = buildSlideTemplateSlide(
        templateId,
        `kb-tpl-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
        idx + 2,
        {
          slideWidth: PAGE_W,
          slideHeight: 720,
          // 模板占位文案走内核 i18n 词包(简中齐全),否则默认英文
          translate: (key: string) => translateViewerKey(key),
        },
      );
      // 版式标记:编辑器「主题换装」按它选装饰模板(pptxThemes.layoutOfSlide)
      (slide as { name?: string }).name = `kb-layout:${templateId}`;
      bridge.applySlidesUpdate(
        (slides) => [...slides.slice(0, idx + 1), slide, ...slides.slice(idx + 1)],
        `新建${LAYOUT_ZH[templateId] ?? templateId}`,
      );
      h.goTo(idx + 1);
    },
    [],
  );

  const layoutItems = SLIDE_TEMPLATES.filter((t) => t.id !== "blank").map((t) => ({
    key: `layout:${t.id}`,
    label: LAYOUT_ZH[t.id] ?? t.id,
  }));

  return (
    <Dropdown
      menu={{
        items: [
          { key: "blank", label: "空白幻灯片" },
          { type: "divider" },
          ...layoutItems,
          { type: "divider" },
          { key: "duplicate", label: "复制当前页" },
          { key: "delete", label: "删除当前页" },
        ],
        onClick: ({ key, domEvent }) => {
          domEvent.stopPropagation();
          const h = handleRef.current;
          if (!h) return;
          try {
            if (key === "blank") {
              h.addSlide();
              h.goTo(h.getActiveSlideIndex() + 1);
              onChanged();
            } else if (key.startsWith("layout:")) {
              insertLayout(h, key.slice(7) as SlideTemplateId);
              onChanged();
            } else if (key === "duplicate") {
              h.duplicateSlides([h.getActiveSlideIndex()]);
              onChanged();
            } else if (key === "delete") {
              h.deleteSlides([h.getActiveSlideIndex()]);
              onChanged();
            }
          } catch {
            /* 内核未就绪 */
          }
        },
      }}
    >
      {/* 幽灵列表项(owner 1001 方案A):与缩略图同款虚线项,hover 变主题色 */}
      <button
        type="button"
        data-testid="kb-slides-new-slide"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 3,
          width: "100%",
          aspectRatio: "16 / 9",
          border: "1.5px dashed var(--pptx-border)",
          borderRadius: 5,
          background: "transparent",
          color: "var(--pptx-muted-foreground)",
          fontSize: 11,
          lineHeight: 1,
          whiteSpace: "nowrap",
          cursor: "pointer",
          transition: "border-color .15s, color .15s, background .15s",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.borderColor = "var(--pptx-primary)";
          e.currentTarget.style.color = "var(--pptx-primary)";
          e.currentTarget.style.background = "var(--pptx-accent)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.borderColor = "var(--pptx-border)";
          e.currentTarget.style.color = "var(--pptx-muted-foreground)";
          e.currentTarget.style.background = "transparent";
        }}
      >
        <span style={{ fontSize: 16, lineHeight: 1 }}>＋</span>
        <span>新建幻灯片</span>
      </button>
    </Dropdown>
  );
}

/* ── 中段工具栏:插入(文本/形状/图片/表格) + 格式开关 + 历史 + 缩放 ── */

export interface SlidesToolbarProps extends KbSlidesChromeProps {
  formatOpen: boolean;
  onToggleFormat: () => void;
  /** 当前内核 deck 代次(key={deck.key} 重挂载);换稿时历史清零同步复位 */
  deckKey: number;
  onPresent?: () => void;
  onSwitchMode?: () => void;
}

export function SlidesToolbar({
  handleRef,
  onChanged,
  formatOpen,
  onToggleFormat,
  deckKey,
  drawTool,
  onPresent,
  onSwitchMode,
}: SlidesToolbarProps) {
  const [zoomPct, setZoomPct] = useState(100);
  // 初始无历史=撤销/恢复都禁用:首帧就给正确态,杜绝「一进来亮着、
  // 内核就绪后又灭掉」的假可用闪变(轮询接管真实态)。
  const [hist, setHist] = useState({ u: false, r: false });
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  // 墨迹色/粗细只在 host 侧选(精简档没有内核 Draw ribbon),arm 时统一下发内核
  const [drawColor, setDrawColor] = useState("#E03131");
  const [drawWidth, setDrawWidth] = useState(4);
  const hover = useHoverBtnStyle();
  // 自适应(owner 规矩 1001):工具不够宽时低频项收进「···更多」,绝不横滚/硬挤。
  // 不用 ResizeObserver(预览宿主里回调不投递的实测坑),layoutEffect+resize 直测。
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  const applyWidth = useCallback(() => {
    const w = wrapRef.current?.getBoundingClientRect().width ?? 0;
    // 滞回:收窄<640 进紧凑,放宽>720 才退出(边界不抖动)
    setCompact((prev) => (prev ? w < 720 : w < 640));
  }, []);
  useLayoutEffect(() => {
    applyWidth();
    window.addEventListener("resize", applyWidth);
    return () => window.removeEventListener("resize", applyWidth);
  }, [applyWidth, formatOpen, deckKey]);

  // 换稿(内核重挂载):新稿历史为空,立即回禁用,等轮询重探
  useEffect(() => {
    setHist({ u: false, r: false });
  }, [deckKey]);

  // 撤销/恢复禁用态(内核 canUndo/canRedo;短轮询取值)
  useEffect(() => {
    const iv = window.setInterval(() => {
      const h = handleRef.current;
      if (!h?.canUndo || !h?.canRedo) return;
      try {
        const u = h.canUndo();
        const r = h.canRedo();
        setHist((p) => (p.u === u && p.r === r ? p : { u, r }));
      } catch {
        /* 内核未就绪 */
      }
    }, 300);
    return () => window.clearInterval(iv);
  }, [handleRef]);

  /** 纯函数式插入(新数组/新对象),插入后自动选中新元素 */
  const insertElements = useCallback(
    (els: AnyElement[], label: string) => {
      const handle = handleRef.current;
      const bridge = getBridge(handleRef);
      if (!handle || !bridge) return;
      try {
        const idx = handle.getActiveSlideIndex();
        bridge.applySlidesUpdate(
          (slides) =>
            slides.map((s, i) =>
              i === idx ? { ...s, elements: [...((s.elements as AnyElement[]) || []), ...els] } : s,
            ),
          label,
        );
        const ids = els.map((e) => e.id).filter((v): v is string => typeof v === "string");
        if (ids.length) bridge.selectElements(idx, ids);
        onChanged();
      } catch {
        /* 内核未就绪 */
      }
    },
    [handleRef, onChanged],
  );

  /** 本地图片 → data URI 内嵌进 pptx(资产随文件走,无外链无过期) */
  const insertImageFile = useCallback(
    async (file: File): Promise<void> => {
      if (!file.type.startsWith("image/")) return;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => resolve({ w: 960, h: 540 });
        img.src = dataUrl;
      });
      const width = Math.min(8, dims.w / 96);
      const height = Math.max(0.5, width * (dims.h / dims.w));
      insertElements(
        [
          {
            type: "image",
            id: `img_${Date.now().toString(36)}`,
            x: px((10 - width) / 2),
            y: px(1.6),
            width: px(width),
            height: px(height),
            imageData: dataUrl,
          } as unknown as AnyElement,
        ],
        "插入图片",
      );
    },
    [insertElements],
  );

  /** 插入形状(宽/窄两形态共用);key ∈ rect/roundRect/ellipse */
  const insertShape = useCallback(
    (key: string) =>
      insertElements(
        [
          createShapeElement(key, {
            x: px(3.5),
            y: px(2.3),
            width: px(2.5),
            height: px(1.6),
            fill: { type: "solid", color: "#4472C4" },
          } as never),
        ],
        "插入形状",
      ),
    [insertElements],
  );

  /** 插入 3×3 表格(宽/窄两形态共用) */
  const insertTable = useCallback(
    () =>
      insertElements(
        [
          {
            type: "table",
            id: `tbl_${Date.now().toString(36)}`,
            x: px(2),
            y: px(1.8),
            width: px(6),
            height: px(2.4),
            tableData: {
              rows: [
                { cells: [{ text: "列 1" }, { text: "列 2" }, { text: "列 3" }] },
                { cells: [{ text: "" }, { text: "" }, { text: "" }] },
                { cells: [{ text: "" }, { text: "" }, { text: "" }] },
              ],
              columnWidths: [1 / 3, 1 / 3, 1 / 3],
              firstRowHeader: true,
              bandedRows: true,
            },
          } as unknown as AnyElement,
        ],
        "插入表格",
      ),
    [insertElements],
  );

  /** 插入图表(6 常用型;页面 1280 宽,默认 480x320 居中) */
  const insertChart = useCallback(
    (kind: InsertChartKind) => {
      insertElements(
        [
          createDefaultChartElement(kind, {
            x: 400,
            y: 150,
            width: 480,
            height: 320,
          }) as unknown as AnyElement,
        ],
        "插入图表",
      );
    },
    [insertElements],
  );

  /** 本地媒体(视频/音频)→ data URI 内嵌;50MB 上限防文件虚胖拖垮保存链 */
  const insertMediaFile = useCallback(
    (file: File): void => {
      const kind = file.type.startsWith("video/")
        ? "video"
        : file.type.startsWith("audio/")
          ? "audio"
          : null;
      if (!kind) {
        message.warning("仅支持视频/音频文件");
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        message.warning("媒体文件需小于 50MB(内嵌过大媒体会让文档保存和下载明显变慢)");
        return;
      }
      void (async () => {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("读取媒体失败"));
          reader.readAsDataURL(file);
        });
        insertElements(
          [
            {
              type: "media",
              id: `media_${Date.now().toString(36)}`,
              mediaType: kind,
              mediaMimeType: file.type || undefined,
              mediaData: dataUrl,
              ...(kind === "audio"
                ? { x: px(2.9), y: px(4.45), width: px(4.2), height: px(0.65) }
                : { x: px(2.15), y: px(1.5), width: px(6), height: px(3.375) }),
            } as unknown as AnyElement,
          ],
          kind === "audio" ? "插入音频" : "插入视频",
        );
      })();
    },
    [insertElements],
  );

  /** 画笔工具下发:arm/换笔时把 host 侧色宽一并同步内核 */
  const armDrawTool = useCallback(
    (tool: KbDrawTool) => {
      withHandle(handleRef, (h) => {
        h.setDrawingColor(drawColor);
        h.setDrawingWidth(drawWidth);
        h.setActiveTool(tool);
      });
    },
    [handleRef, drawColor, drawWidth],
  );

  const iconBtn = (
    icon: React.ReactNode,
    title: string,
    onClick: () => void,
    disabled = false,
  ) => (
    <Tooltip title={title} placement="bottom">
      <button
        type="button"
        aria-label={title}
        disabled={disabled}
        onClick={onClick}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 32,
          height: 28,
          border: "none",
          borderRadius: 6,
          background: "transparent",
          color: disabled ? "var(--pptx-muted-foreground)" : "var(--pptx-foreground)",
          cursor: disabled ? "not-allowed" : "pointer",
          fontSize: 15,
          opacity: disabled ? 0.4 : 1,
        }}
        onMouseEnter={(e) => hover(e, "enter", { disabled })}
        onMouseLeave={(e) => hover(e, "leave", { disabled, offColor: disabled ? "var(--pptx-muted-foreground)" : undefined })}
      >
        {icon}
      </button>
    </Tooltip>
  );

  const groupStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 2,
  };
  const gap = <span style={{ width: 8 }} />;

  return (
    <div
      ref={wrapRef}
      style={{
        height: "100%",
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "0 12px",
        // 操作行灰底(亮色由宿主经 --kb-toolbar-bg 提供),与画布同色无缝;
        // 组内按钮一律同色透明,不再做白底分段。
        // 自适应规矩(owner 1001):禁止横滚——窄时低频项收进「···更多」
        background: "var(--kb-toolbar-bg, var(--pptx-card))",
        overflow: "hidden",
        minWidth: 0,
      }}
      data-testid="kb-slides-toolbar"
      data-compact={compact ? "1" : "0"}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void insertImageFile(file);
        }}
      />
      <input
        ref={mediaInputRef}
        type="file"
        accept="video/*,audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) insertMediaFile(file);
        }}
      />
      {/* 历史:编辑栏左端(顶栏不放编辑动作) */}
      <div style={groupStyle}>
        {iconBtn(<UndoOutlined />, "撤销", () => withHandle(handleRef, (h) => h.undo()), !hist.u)}
        {iconBtn(<RedoOutlined />, "恢复", () => withHandle(handleRef, (h) => h.redo()), !hist.r)}
      </div>
      {gap}
      {/* 插入组:飞书式大按钮竖排,整组在工具栏中段居中;格式开关随组紧邻。
          画笔 arm 时整组让位给绘图工具条(内核 suis.7 handle 驱动,完成即回) */}
      <div style={{ flex: 1 }} />
      <div style={groupStyle}>
        {drawTool !== undefined && drawTool !== "select" ? (
          <>
            {([
              ["pen", <EditOutlined key="pen" />, "画笔"],
              ["highlighter", <HighlightOutlined key="hl" />, "荧光笔"],
              ["eraser", <ClearOutlined key="er" />, "橡皮"],
              ["freeform", <span key="ff" style={{ fontSize: 14, lineHeight: 1 }}>〰</span>, "自由形状"],
            ] as Array<[KbDrawTool, React.ReactNode, string]>).map(([tool, icon, title]) => (
              <Tooltip key={tool} title={title} placement="bottom">
                <button
                  type="button"
                  aria-label={title}
                  aria-pressed={drawTool === tool}
                  data-testid={`kb-slides-draw-${tool}`}
                  onClick={() => armDrawTool(tool)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 32,
                    height: 28,
                    border: "none",
                    borderRadius: 6,
                    background: drawTool === tool ? "var(--pptx-accent)" : "transparent",
                    color: drawTool === tool ? "var(--pptx-primary)" : "var(--pptx-foreground)",
                    cursor: "pointer",
                  }}
                  onMouseEnter={(e) => {
                    if (drawTool !== tool) {
                      e.currentTarget.style.background = "var(--pptx-accent)";
                      e.currentTarget.style.color = "var(--pptx-primary)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (drawTool !== tool) {
                      e.currentTarget.style.background = "transparent";
                      e.currentTarget.style.color = "var(--pptx-foreground)";
                    }
                  }}
                >
                  {icon}
                </button>
              </Tooltip>
            ))}
            <span style={{ width: 6 }} />
            <Dropdown
              trigger={["click"]}
              menu={{
                items: INK_COLORS.map((c) => ({
                  key: c,
                  label: (
                    <span
                      style={{
                        display: "inline-block",
                        width: 14,
                        height: 14,
                        borderRadius: "50%",
                        background: c,
                        border: "1px solid rgba(15,23,42,0.25)",
                        verticalAlign: "middle",
                      }}
                    />
                  ),
                })),
                selectedKeys: [drawColor],
                onClick: ({ key }) => {
                  setDrawColor(key);
                  withHandle(handleRef, (h) => h.setDrawingColor(key));
                },
              }}
            >
              <button
                type="button"
                aria-label="墨迹颜色"
                title="墨迹颜色"
                data-testid="kb-slides-draw-color"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  height: 28,
                  padding: "0 6px",
                  border: "none",
                  borderRadius: 6,
                  background: "transparent",
                  color: "var(--pptx-foreground)",
                  cursor: "pointer",
                }}
                onMouseEnter={(e) => hover(e, "enter")}
                onMouseLeave={(e) => hover(e, "leave")}
              >
                <span
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: "50%",
                    background: drawColor,
                    border: "1px solid rgba(15,23,42,0.25)",
                  }}
                />
                <DownOutlined aria-hidden style={{ fontSize: 9 }} />
              </button>
            </Dropdown>
            <Dropdown
              trigger={["click"]}
              menu={{
                items: INK_WIDTHS.map((w) => ({ key: String(w.v), label: w.label })),
                selectedKeys: [String(drawWidth)],
                onClick: ({ key }) => {
                  const v = Number(key);
                  setDrawWidth(v);
                  withHandle(handleRef, (h) => h.setDrawingWidth(v));
                },
              }}
            >
              <button
                type="button"
                aria-label="墨迹粗细"
                title="墨迹粗细"
                data-testid="kb-slides-draw-width"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  height: 28,
                  padding: "0 6px",
                  border: "none",
                  borderRadius: 6,
                  background: "transparent",
                  color: "var(--pptx-foreground)",
                  cursor: "pointer",
                }}
                onMouseEnter={(e) => hover(e, "enter")}
                onMouseLeave={(e) => hover(e, "leave")}
              >
                <span
                  style={{
                    width: drawWidth <= 2 ? 6 : drawWidth <= 4 ? 9 : drawWidth <= 6 ? 12 : 15,
                    height: drawWidth <= 2 ? 6 : drawWidth <= 4 ? 9 : drawWidth <= 6 ? 12 : 15,
                    borderRadius: "50%",
                    background: "var(--pptx-foreground)",
                  }}
                />
                <DownOutlined aria-hidden style={{ fontSize: 9 }} />
              </button>
            </Dropdown>
            <span style={{ width: 6 }} />
            <BigInsertButton
              icon={<CheckOutlined />}
              label="完成"
              onClick={() => withHandle(handleRef, (h) => h.setActiveTool("select"))}
              testid="kb-slides-draw-done"
            />
          </>
        ) : (
          <>
        <BigInsertButton
          icon="T"
          label="文本"
          onClick={() =>
            insertElements(
              [
                createTextElement("文本", {
                  x: px(3.2),
                  y: px(2.5),
                  width: px(4),
                  height: px(0.9),
                  fontSize: 18,
                }),
              ],
              "插入文本",
            )
          }
          testid="kb-slides-insert-text"
        />
        {compact ? (
          /* 窄形态(owner 规矩 1001):低频插入项收进「···更多」,常驻只留 文本/格式 */
          <Dropdown
            menu={{
              items: [
                { key: "image", icon: <PictureOutlined />, label: "图片" },
                { key: "table", icon: <TableOutlined />, label: "表格" },
                { type: "divider" },
                { key: "rect", label: "矩形" },
                { key: "roundRect", label: "圆角矩形" },
                { key: "ellipse", label: "椭圆" },
                { type: "divider" },
                { key: "media", label: "媒体（视频/音频，≤50MB）" },
                {
                  key: "chart",
                  label: "图表",
                  children: CHART_KINDS.map((c) => ({ key: `chart:${c.id}`, label: c.label })),
                },
                { key: "draw", label: "绘图（画笔）" },
              ],
              onClick: ({ key }) => {
                if (key === "image") imageInputRef.current?.click();
                else if (key === "media") mediaInputRef.current?.click();
                else if (key === "table") insertTable();
                else if (key === "draw") armDrawTool("pen");
                else if (key.startsWith("chart:")) insertChart(key.slice(6) as InsertChartKind);
                else insertShape(key);
              },
            }}
          >
            <button
              type="button"
              data-testid="kb-slides-insert-more"
              aria-label="更多插入项"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 1,
                width: 46,
                height: 40,
                border: "none",
                borderRadius: 6,
                background: "transparent",
                color: "var(--pptx-foreground)",
                cursor: "pointer",
              }}
              onMouseEnter={(e) => hover(e, "enter")}
              onMouseLeave={(e) => hover(e, "leave")}
            >
              <span style={{ fontSize: 16, lineHeight: 1, letterSpacing: 1 }}>···</span>
              <span style={{ fontSize: 11, lineHeight: 1 }}>更多</span>
            </button>
          </Dropdown>
        ) : (
          <>
        <Dropdown
          menu={{
            items: [
              { key: "rect", label: "矩形" },
              { key: "roundRect", label: "圆角矩形" },
              { key: "ellipse", label: "椭圆" },
            ],
            onClick: ({ key }) => insertShape(key),
          }}
        >
          <button
            type="button"
            data-testid="kb-slides-insert-shape"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 1,
              width: 46,
              height: 40,
              border: "none",
              borderRadius: 6,
              background: "transparent",
              color: "var(--pptx-foreground)",
              cursor: "pointer",
            }}
            onMouseEnter={(e) => hover(e, "enter")}
            onMouseLeave={(e) => hover(e, "leave")}
          >
            <span style={{ fontSize: 16, lineHeight: 1 }}>▭</span>
            <span style={{ fontSize: 11, lineHeight: 1 }}>形状</span>
          </button>
        </Dropdown>
        <BigInsertButton
          icon={<PictureOutlined />}
          label="图片"
          onClick={() => imageInputRef.current?.click()}
          testid="kb-slides-insert-image"
        />
        <BigInsertButton icon={<TableOutlined />} label="表格" onClick={() => insertTable()} testid="kb-slides-insert-table" />
        <BigInsertButton
          icon={<VideoCameraOutlined />}
          label="媒体"
          onClick={() => mediaInputRef.current?.click()}
          testid="kb-slides-insert-media"
        />
        <Dropdown
          menu={{
            items: CHART_KINDS.map((c) => ({ key: c.id, label: c.label })),
            onClick: ({ key }) => insertChart(key as InsertChartKind),
          }}
        >
          <button
            type="button"
            data-testid="kb-slides-insert-chart"
            aria-label="插入图表"
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 1,
              width: 46,
              height: 40,
              border: "none",
              borderRadius: 6,
              background: "transparent",
              color: "var(--pptx-foreground)",
              cursor: "pointer",
            }}
            onMouseEnter={(e) => hover(e, "enter")}
            onMouseLeave={(e) => hover(e, "leave")}
          >
            <BarChartOutlined aria-hidden />
            <span style={{ fontSize: 11, lineHeight: 1 }}>图表</span>
          </button>
        </Dropdown>
        <BigInsertButton
          icon={<EditOutlined />}
          label="绘图"
          onClick={() => armDrawTool("pen")}
          testid="kb-slides-insert-draw"
          active={drawTool !== undefined && drawTool !== "select"}
        />
          </>
        )}
        </>
        )}
        {/* 格式开关(右栏面板),随插入组紧邻排布 */}
        <Tooltip title={formatOpen ? "收起格式面板" : "格式面板"} placement="bottom">
          <button
            type="button"
            aria-label="格式"
            aria-pressed={formatOpen}
            data-testid="kb-slides-format-toggle"
            onClick={onToggleFormat}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 1,
              width: 46,
              height: 40,
              border: "none",
              borderRadius: 6,
              background: formatOpen ? "var(--pptx-accent)" : "transparent",
              color: formatOpen ? "var(--pptx-primary)" : "var(--pptx-foreground)",
              cursor: "pointer",
            }}
          >
            <span style={{ fontSize: 16, lineHeight: 1 }}>⚙</span>
            <span style={{ fontSize: 11, lineHeight: 1 }}>格式</span>
          </button>
        </Tooltip>
      </div>
      <div style={{ flex: 1 }} />
      {/* 缩放:最右端飞书式 [-] 100% [+] 同色无边框 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          height: 26,
          padding: "0 2px",
        }}
        data-testid="kb-slides-zoom"
      >
        <Tooltip title="缩小" placement="bottom">
          <button
            type="button"
            aria-label="缩小"
            onClick={() =>
              withHandle(handleRef, (h) => {
                h.zoomOut();
                setZoomPct(Math.round(h.getZoom() * 100));
              })
            }
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 24,
              height: 22,
              border: "none",
              borderRadius: 4,
              background: "transparent",
              color: "var(--pptx-muted-foreground)",
              cursor: "pointer",
              fontSize: 14,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "var(--pptx-accent)";
              e.currentTarget.style.color = "var(--pptx-primary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
              e.currentTarget.style.color = "var(--pptx-muted-foreground)";
            }}
          >
            <MinusOutlined aria-hidden />
          </button>
        </Tooltip>
        <span
          style={{
            fontSize: 12,
            fontVariantNumeric: "tabular-nums",
            color: "var(--pptx-foreground)",
            minWidth: 40,
            textAlign: "center",
          }}
        >
          {zoomPct}%
        </span>
        <Tooltip title="放大" placement="bottom">
          <button
            type="button"
            aria-label="放大"
            onClick={() =>
              withHandle(handleRef, (h) => {
                h.zoomIn();
                setZoomPct(Math.round(h.getZoom() * 100));
              })
            }
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 24,
              height: 22,
              border: "none",
              borderRadius: 4,
              background: "transparent",
              color: "var(--pptx-muted-foreground)",
              cursor: "pointer",
              fontSize: 14,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "var(--pptx-accent)";
              e.currentTarget.style.color = "var(--pptx-primary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
              e.currentTarget.style.color = "var(--pptx-muted-foreground)";
            }}
          >
            <PlusOutlined aria-hidden />
          </button>
        </Tooltip>
      </div>
      {onPresent || onSwitchMode ? (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "0 0 auto", marginLeft: 2 }}>
          {onPresent ? (
            <button
              type="button"
              data-testid="cf-slides-present"
              className="cf-sl-top-action cf-sl-top-action--primary"
              onClick={onPresent}
              title="从头放映幻灯片"
            >
              <span aria-hidden style={{ fontSize: 10 }}>▶</span> 播放
            </button>
          ) : null}
          {onSwitchMode ? (
            <button
              type="button"
              data-testid="cf-slides-mode-switch"
              className="cf-sl-top-action"
              onClick={onSwitchMode}
              title="切换到完整 PowerPoint 专业界面"
            >
              专业模式
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function withHandle(
  handleRef: React.RefObject<PowerPointViewerHandle | null>,
  fn: (h: PowerPointViewerHandle) => void,
) {
  const h = handleRef.current;
  if (!h) return;
  try {
    fn(h);
  } catch {
    /* 内核未就绪 */
  }
}

/* ── 右栏上下文面板:选中元素 → 属性;未选中 → 幻灯片背景 ── */

const sectionTitle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--pptx-muted-foreground)",
  margin: "0 0 8px",
};

function ColorSwatches({
  onPick,
  current,
}: {
  onPick: (c: string) => void;
  current?: string;
}) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 6 }}>
      {COLOR_PRESETS.map((color) => (
        <Tooltip key={color} title={color} placement="bottom">
          <button
            type="button"
            aria-label={`颜色 ${color}`}
            onClick={() => onPick(color)}
            style={{
              height: 24,
              borderRadius: 4,
              border:
                current && current.toUpperCase() === color.toUpperCase()
                  ? "2px solid var(--pptx-primary)"
                  : "1px solid var(--pptx-border)",
              background: color,
              cursor: "pointer",
            }}
          />
        </Tooltip>
      ))}
    </div>
  );
}

/** 文字段:字体/字号/加粗/倾斜/下划线/对齐/字体颜色(值回读自选中元素) */
function TextSection({
  el,
  onApply,
}: {
  el: AnyElement;
  onApply: (updates: Record<string, unknown>) => void;
}) {
  const ts = readTextStyle(el);
  const fontFamily = typeof ts.fontFamily === "string" ? ts.fontFamily : "Calibri";
  const fontSize = typeof ts.fontSize === "number" ? ts.fontSize : 18;
  const color = typeof ts.color === "string" ? ts.color : undefined;
  const align = (typeof ts.align === "string" ? ts.align : "left") as "left" | "center" | "right";
  const [alignState, setAlignState] = useState(align);
  useEffect(() => setAlignState(align), [el.id, align]);

  const toggle = (key: "bold" | "italic" | "underline") => onApply({ [key]: !ts[key] });

  return (
    <div>
      <div style={sectionTitle}>文字</div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Select
          size="small"
          variant="borderless"
          style={{ flex: 1, minWidth: 0 }}
          value={fontFamily}
          onChange={(v) => onApply({ fontFamily: v })}
          options={FONT_FAMILIES.map((f) => ({ value: f, label: f }))}
          popupMatchSelectWidth={false}
        />
        <InputNumber
          size="small"
          variant="borderless"
          min={8}
          max={96}
          value={fontSize}
          style={{ width: 56 }}
          controls={false}
          onChange={(v) => {
            if (typeof v === "number") onApply({ fontSize: v });
          }}
          prefix={<FontSizeOutlined style={{ fontSize: 12, opacity: 0.6 }} />}
        />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 2, marginTop: 8 }}>
        <Tooltip title="加粗" placement="bottom">
          <button type="button" aria-label="加粗" onClick={() => toggle("bold")} style={biusStyle(Boolean(ts.bold))}>
            <BoldOutlined />
          </button>
        </Tooltip>
        <Tooltip title="倾斜" placement="bottom">
          <button type="button" aria-label="倾斜" onClick={() => toggle("italic")} style={biusStyle(Boolean(ts.italic))}>
            <ItalicOutlined />
          </button>
        </Tooltip>
        <Tooltip title="下划线" placement="bottom">
          <button type="button" aria-label="下划线" onClick={() => toggle("underline")} style={biusStyle(Boolean(ts.underline))}>
            <UnderlineOutlined />
          </button>
        </Tooltip>
        <span style={{ width: 6 }} />
        <Dropdown
          menu={{
            selectable: true,
            selectedKeys: [alignState],
            items: [
              { key: "left", label: "左对齐" },
              { key: "center", label: "居中" },
              { key: "right", label: "右对齐" },
            ],
            onClick: ({ key }) => {
              const v = key as "left" | "center" | "right";
              setAlignState(v);
              onApply({ align: v });
            },
          }}
        >
          <button type="button" aria-label="对齐" style={biusStyle(false)}>
            ☰
          </button>
        </Dropdown>
      </div>
      <div style={{ marginTop: 12 }}>
        <div style={sectionTitle}>字体颜色</div>
        <ColorSwatches current={color} onPick={(c) => onApply({ fontColor: c })} />
      </div>
    </div>
  );
}

function biusStyle(active: boolean): React.CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 30,
    height: 28,
    border: "none",
    borderRadius: 6,
    background: active ? "var(--pptx-accent)" : "transparent",
    color: active ? "var(--pptx-primary)" : "var(--pptx-foreground)",
    cursor: "pointer",
    fontSize: 14,
  };
}

/** 形状段:填充 + 线条 */
function ShapeSection({
  el,
  onApply,
}: {
  el: AnyElement;
  onApply: (updates: Record<string, unknown>) => void;
}) {
  const ss = (el as unknown as { shapeStyle?: Record<string, unknown> }).shapeStyle ?? {};
  const fill = typeof ss.fillColor === "string" ? ss.fillColor : undefined;
  const stroke = typeof ss.strokeColor === "string" ? ss.strokeColor : undefined;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div style={sectionTitle}>填充</div>
        <ColorSwatches current={fill} onPick={(c) => onApply({ fillColor: c })} />
      </div>
      <div>
        <div style={sectionTitle}>线条</div>
        <ColorSwatches current={stroke} onPick={(c) => onApply({ strokeColor: c })} />
      </div>
    </div>
  );
}

/** 图片段:替换图片 + 删除 */
function ImageSection({
  el,
  handleRef,
  onChanged,
}: {
  el: AnyElement;
  handleRef: React.RefObject<PowerPointViewerHandle | null>;
  onChanged: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const replaceImage = async (file: File) => {
    const handle = handleRef.current;
    const bridge = getBridge(handleRef);
    if (!handle || !bridge) return;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
    const idx = handle.getActiveSlideIndex();
    bridge.applySlidesUpdate(
      (slides) =>
        slides.map((s, i) =>
          i === idx
            ? {
                ...s,
                elements: (s.elements as AnyElement[]).map((e) =>
                  e.id === el.id ? ({ ...e, imageData: dataUrl } as AnyElement) : e,
                ),
              }
            : s,
        ),
      "替换图片",
    );
    onChanged();
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void replaceImage(file);
        }}
      />
      <button type="button" data-testid="kb-slides-image-replace" onClick={() => inputRef.current?.click()} style={actionBtn}>
        替换图片
      </button>
    </div>
  );
}

const actionBtn: React.CSSProperties = {
  height: 28,
  padding: "0 12px",
  border: "1px solid var(--pptx-border)",
  borderRadius: 6,
  background: "var(--pptx-card)",
  color: "var(--pptx-foreground)",
  fontSize: 12,
  cursor: "pointer",
};

/** 上下文面板主体:按选中元素类型切段 */
function ElementInspector({
  el,
  handleRef,
  onChanged,
}: {
  el: AnyElement;
  handleRef: React.RefObject<PowerPointViewerHandle | null>;
  onChanged: () => void;
}) {
  const apply = useCallback(
    (updates: Record<string, unknown>) => {
      const handle = handleRef.current;
      const bridge = getBridge(handleRef);
      if (!handle || !bridge) return;
      bridge.updateElement(handle.getActiveSlideIndex(), el.id, updates);
      onChanged();
    },
    [handleRef, onChanged, el.id],
  );
  const remove = () => {
    const handle = handleRef.current;
    if (!handle) return;
    handle.deleteElements([el.id]);
    onChanged();
  };
  const typeName =
    el.type === "text" ? "文本" : el.type === "shape" ? "形状" : el.type === "image" ? "图片" : el.type === "table" ? "表格" : "元素";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>已选中:{typeName}</div>
      {(el.type === "text" || (el.type === "shape" && Boolean((el as { text?: string }).text))) && (
        <TextSection el={el} onApply={apply} />
      )}
      {el.type === "shape" && (
        <ShapeSection
          el={el}
          onApply={apply}
        />
      )}
      {el.type === "image" && <ImageSection el={el} handleRef={handleRef} onChanged={onChanged} />}
      {el.type === "table" && (
        <div style={{ fontSize: 12, color: "var(--pptx-muted-foreground)" }}>双击画布中的单元格即可编辑内容</div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          data-testid="kb-slides-element-duplicate"
          onClick={() =>
            withHandle(handleRef, (h) => {
              h.duplicateElement(el.id);
            })
          }
          style={actionBtn}
        >
          复制元素
        </button>
        <button
          type="button"
          data-testid="kb-slides-element-delete"
          onClick={remove}
          style={{ ...actionBtn, color: "#FF4D4F" }}
        >
          删除元素
        </button>
      </div>
    </div>
  );
}

/** 背景段(未选中元素时):主题一键底色 + 当前页纯色背景 + 应用到全部 */
/** 主题换装(编辑器侧):对内核 slides 做幂等换装 + 统一底色 + 文字色随主题。
 * 一次 applySlidesUpdate = 一条撤销记录;装饰元素带 kb-decor 标记,反复换装不翻倍。 */
type ThemeLintSlideX = import("./ppt/pptxLint").LintSlide;

function applyThemeToSlides(
  slides: ThemeLintSlideX[],
  theme: (typeof SLIDE_THEMES)[number],
): void {
  // 必须克隆:bridge 的 applySlidesUpdate 靠新旧对象图差异感知变更,
  // 原地 mutate 同一引用会让换装静默失效(底色却因旧代码 map 新对象而生效——
  // 这正是「点了主题只有底色变」的历史 bug 形态)
  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const clone: ThemeLintSlideX = {
      ...slide,
      elements: slide.elements.map((el) => ({ ...el })),
    };
    const layout = layoutOfSlide({ name: (clone as { name?: string }).name }) || inferSlideLayout(clone);
    applyThemeDecorationsIdempotent(clone, layout, theme);
    clone.backgroundColor = theme.background;
    for (const el of clone.elements) {
      if (el.type === "text" && typeof el.text === "string" && el.text.trim()) {
        el.textStyle = { ...(el.textStyle ?? {}), color: theme.text };
      }
    }
    // 页上有背景板:用新主题重铺(顺序=先装饰后板子,板子元素垫在 wash 之上;
    // canvas 板现绘 PNG 自动跟新主题配色;板子 tone 的文字色在重铺时最终定色)
    const board = boardOfSlide(clone);
    slides[i] = board ? applyBackgroundBoard(clone, board, theme) : clone;
  }
}

/** 背景段:版式(预览网格,当前页切换)+ 主题/背景填充(颜色选择器/图片/应用到全部) */
function BackgroundPanel({
  handleRef,
  onChanged,
}: {
  handleRef: React.RefObject<PowerPointViewerHandle | null>;
  onChanged: () => void;
}) {
  const [activeThemeId, setActiveThemeId] = useState<string | null>(null);
  const [fillHistory, setFillHistory] = useState<string[]>([]);

  const applyTheme = useCallback(
    (themeId: string) => {
      const theme = themeById(themeId);
      const bridge = getBridge(handleRef);
      if (!theme || !bridge) return;
      bridge.applySlidesUpdate(
        (slides) => {
          applyThemeToSlides(slides as unknown as ThemeLintSlideX[], theme);
          return slides;
        },
        `应用主题:${theme.name}`,
      );
      setActiveThemeId(themeId);
      onChanged();
    },
    [handleRef, onChanged],
  );

  // 选中态推导:全部页底色一致且等于某主题 background → 该主题在套
  const derivedThemeId = useCallback((): string | null => {
    const bridge = getBridge(handleRef);
    const slides = bridge?.getSlides?.() ?? [];
    if (slides.length === 0) return null;
    const bgs = new Set(slides.map((s) => String(s.backgroundColor ?? "").toUpperCase()));
    if (bgs.size !== 1) return null;
    const hit = SLIDE_THEMES.find((t) => t.background.toUpperCase() === [...bgs][0]);
    return hit?.id ?? null;
  }, [handleRef]);
  useEffect(() => {
    setActiveThemeId((cur) => cur ?? derivedThemeId());
    // 仅初始化一次:面板挂载时推导,此后由点击接管
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [searchKw, setSearchKw] = useState("");
  const [imgBusy, setImgBusy] = useState<"upload" | "search" | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 当前页 index 与版式(渲染期读一次;换页/更新后由 onChanged 触发重渲)
  const slideIndex = handleRef.current?.getActiveSlideIndex?.() ?? 0;
  const activeTheme = themeById(activeThemeId) ?? SLIDE_THEMES[0];
  const currentLayout = (() => {
    const bridge = getBridge(handleRef);
    const s = bridge?.getSlides?.()[slideIndex] as { name?: string } | undefined;
    if (!s) return "";
    return layoutOfSlide(s) || inferSlideLayout(s as unknown as LintSlide);
  })();

  /** 填充/换版式后的统一回调:把本次填充记入历史(去重,≤16 条)再通知宿主 */
  const handleChanged = useCallback(() => {
    try {
      const bridge = getBridge(handleRef);
      const s = bridge?.getSlides?.()[slideIndex];
      const fill = s ? readSlideFill(s) : null;
      const entry = fill ? fillToHistoryEntry(fill) : null;
      if (entry) setFillHistory((h) => (h.includes(entry) ? h : [entry, ...h].slice(0, 16)));
    } catch {
      // 历史记录失败不阻塞主流程
    }
    onChanged();
  }, [handleRef, slideIndex, onChanged]);

  /** 版式网格点击:当前页「字段抽取→按新版式重建→回填」,多余元素保留(怪但不丢) */
  const handlePickLayout = useCallback(
    (layoutId: string) => {
      const handle = handleRef.current;
      const bridge = getBridge(handleRef);
      if (!handle || !bridge) return;
      const idx = handle.getActiveSlideIndex();
      bridge.applySlidesUpdate(
        (slides) => {
          const arr = slides as unknown as ThemeLintSlideX[];
          arr[idx] = switchSlideLayout(arr[idx], layoutId, activeTheme) as unknown as ThemeLintSlideX;
          return slides;
        },
        `切换版式:${layoutId}`,
      );
      onChanged();
    },
    [handleRef, activeTheme, onChanged],
  );

  const setSlideBackgroundImage = useCallback(
    (uri: string | undefined, all: boolean, label: string) => {
      const handle = handleRef.current;
      const bridge = getBridge(handleRef);
      if (!handle || !bridge) return;
      const idx = handle.getActiveSlideIndex();
      bridge.applySlidesUpdate(
        (slides) =>
          slides.map((s, i) => (all || i === idx ? { ...s, backgroundImage: uri } : s)),
        label,
      );
      onChanged();
    },
    [handleRef, onChanged],
  );

  const onUploadImage = useCallback(
    async (file: File) => {
      setImgBusy("upload");
      try {
        const uri = await fileToDataUri(file);
        setSlideBackgroundImage(uri, false, "设置图片背景");
        message.success("图片背景已应用(当前页)");
      } catch (e) {
        message.error(e instanceof Error ? e.message : "图片读取失败");
      } finally {
        setImgBusy(null);
        if (fileRef.current) fileRef.current.value = "";
      }
    },
    [setSlideBackgroundImage],
  );

  const onSearchImage = useCallback(
    async (kw: string) => {
      const keyword = kw.trim();
      if (!keyword) {
        message.warning("先输入图搜关键词");
        return;
      }
      setImgBusy("search");
      try {
        const { dataUri, provider } = await searchImageAsDataUri(keyword);
        setSlideBackgroundImage(dataUri, false, "图搜配图背景");
        message.success(`图搜配图已应用(${provider})`);
      } catch (e) {
        message.error(e instanceof Error ? e.message : "图搜失败");
      } finally {
        setImgBusy(null);
      }
    },
    [setSlideBackgroundImage],
  );

  const handlePickImage = useCallback(
    (mode: "upload" | "search") => {
      if (mode === "upload") fileRef.current?.click();
      else void onSearchImage(searchKw);
    },
    [onSearchImage, searchKw],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div style={sectionTitle}>主题(颜色)</div>
        <div style={{ fontSize: 12, color: "var(--pptx-muted-foreground)", marginBottom: 8 }}>
          背景填充作用于当前页;预设渐变即主题配色
        </div>
        <SlidesBackgroundFill
          bridge={getBridge(handleRef)}
          slideIndex={slideIndex}
          onChanged={handleChanged}
          history={fillHistory}
          theme={activeTheme}
          onPickImage={handlePickImage}
          onPickedTheme={(tid) => setActiveThemeId(tid)}
        />
        <input
          ref={(el) => { fileRef.current = el; }}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onUploadImage(f);
          }}
        />
        <div style={{ marginTop: 10 }}>
          <div style={sectionTitle}>图片背景</div>
          <div style={{ display: "flex", gap: 6 }}>
            <Input
              size="small"
              placeholder="图搜关键词，如 秋日校园"
              value={searchKw}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchKw(e.target.value)}
              onPressEnter={() => void onSearchImage(searchKw)}
              style={{ flex: 1, minWidth: 0 }}
            />
            <Button size="small" loading={imgBusy === "search"} onClick={() => void onSearchImage(searchKw)}>
              搜图
            </Button>
            <Button size="small" loading={imgBusy === "upload"} onClick={() => fileRef.current?.click()}>
              上传
            </Button>
          </div>
        </div>
      </div>
      <SlidesLayoutPicker theme={activeTheme} activeLayout={currentLayout} onPick={handlePickLayout} />
    </div>
  );
}

/** 右栏上下文面板:未选中=背景;选中=元素属性(文字/形状/图片/表格) */
export function SlidesContextPanel({
  handleRef,
  onChanged,
  selectedIds,
}: KbSlidesChromeProps & { selectedIds: string[] }) {
  const id = selectedIds[0] ?? null;
  const el = id
    ? withReturn(handleRef, (h) => h.getElementById(id))
    : null;
  return (
    <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 18 }} data-testid="kb-slides-format-panel">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>格式</div>
      </div>
      {el ? (
        <ElementInspector key={el.id} el={el} handleRef={handleRef} onChanged={onChanged} />
      ) : (
        <>
          <div style={{ fontSize: 12, color: "var(--pptx-muted-foreground)" }}>点击画布中的元素可编辑其属性</div>
          <BackgroundPanel handleRef={handleRef} onChanged={onChanged} />
        </>
      )}
    </div>
  );
}

function withReturn<T>(handleRef: React.RefObject<PowerPointViewerHandle | null>, fn: (h: PowerPointViewerHandle) => T): T | null {
  const h = handleRef.current;
  if (!h) return null;
  try {
    return fn(h);
  } catch {
    return null;
  }
}

/* ── 右栏格式面板 v1(旧静态面板,已由 KbSlidesContextPanel 取代) ── */
