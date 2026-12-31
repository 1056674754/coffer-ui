/**
 * 版式预览网格(飞书幻灯片格式面板同款):12 张 16:9 版式骨架缩略图,
 * 实时跟随当前主题配色;点击任意一张回调 onPick(templateId),由宿主把当前页切换成该版式。
 *
 * 预览渲染用内核 <SlideTemplatePreview>(StaticElementRenderer 静态渲染,
 * 内核"新建幻灯片"画廊同款)。教训(2026-09-21 定谳):此前路线 A 用
 * <SlideCanvas> 渲染缩略图,在完整编辑器上下文里挂载时机不对 → 内核布局
 * 回调不跑 → 12 张卡自上产起在所有浏览器恒空白(本地裸环境正常、元素级
 * 截图强制重绘"有内容"均为假象);换静态渲染器后无挂载依赖,恒可靠。
 * 外层再包一层 scale(THUMB_W/144) 把内核 144px tile 缩到 110px 卡宽。
 */
import React from "react";
import { SlideTemplatePreview, type SlideTemplateId } from "pptx-react-viewer";

import { themeScheme, type SlideTheme } from "./ppt/pptxThemes";

/** 内核版式 id → 中文名(照飞书格式面板用词) */
const LAYOUTS: Array<{ id: SlideTemplateId; label: string }> = [
  { id: "title", label: "标题幻灯片" },
  { id: "titleAndContent", label: "标题和内容" },
  { id: "sectionHeader", label: "节标题" },
  { id: "agenda", label: "议程" },
  { id: "twoContent", label: "两块内容" },
  { id: "comparison", label: "比较" },
  { id: "quote", label: "引用" },
  { id: "timeline", label: "时间线" },
  { id: "keyMetrics", label: "关键指标" },
  { id: "titleOnly", label: "仅标题" },
  { id: "blank", label: "空白" },
  { id: "closing", label: "结束页" },
];

/** 缩略卡宽(2 列网格);内核 SlideTemplatePreview tile 固定 144×81 */
const THUMB_W = 110;
const THUMB_H = Math.round(THUMB_W * (720 / 1280));
const TILE_W = 144;

/** 单张版式预览卡:16:9 静态缩略 + 下方 11px 灰名,active 主题色描边 */
function LayoutPreviewCard({
  templateId,
  label,
  active,
  theme,
  onPick,
}: {
  templateId: SlideTemplateId;
  label: string;
  active: boolean;
  theme: SlideTheme;
  onPick: (layoutId: string) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-testid={`kb-layout-preview-${templateId}`}
      aria-label={`版式 ${label}`}
      onClick={() => onPick(templateId)}
      style={{
        cursor: "pointer",
        padding: 0,
        borderRadius: 8,
        overflow: "hidden",
        background: "var(--pptx-card)",
        border: active ? `2px solid ${theme.primary}` : "1px solid var(--pptx-border)",
        boxShadow: "none",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.boxShadow = "0 2px 8px rgba(0,0,0,.18)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.boxShadow = "none";
      }}
    >
      <span
        style={{
          display: "block",
          width: THUMB_W,
          height: THUMB_H,
          overflow: "hidden",
          background: theme.background,
          pointerEvents: "none",
        }}
      >
        <span
          style={{
            display: "block",
            width: TILE_W,
            transform: `scale(${THUMB_W / TILE_W})`,
            transformOrigin: "top left",
          }}
        >
          <SlideTemplatePreview templateId={templateId} scheme={themeScheme(theme)} />
        </span>
      </span>
      <span
        style={{
          display: "block",
          fontSize: 11,
          lineHeight: "18px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          padding: "0 4px",
          color: active ? theme.primary : "var(--pptx-muted-foreground)",
        }}
      >
        {label}
      </span>
    </button>
  );
}

export interface SlidesLayoutPickerProps {
  /** 当前主题(SLIDE_THEMES 元素;请传稳定引用,如 themeById 结果,保证缓存命中) */
  theme: SlideTheme;
  /** 当前页版式 id(layoutOfSlide / inferSlideLayout 结果;空串 = 未知,不高亮) */
  activeLayout: string;
  /** 点击某张版式预览,宿主负责把当前页切换成该版式 */
  onPick: (layoutId: string) => void;
}

/** 版式预览网格(2 列):12 张 16:9 主题化预览,activeLayout 描边高亮 */
export function SlidesLayoutPicker({ theme, activeLayout, onPick }: SlidesLayoutPickerProps): React.JSX.Element {
  return (
    <div data-testid="kb-slides-layout-picker">
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--pptx-muted-foreground)", margin: "0 0 8px" }}>版式</div>
      <div style={{ fontSize: 12, color: "var(--pptx-muted-foreground)", marginBottom: 8 }}>
        点击把当前页换成该版式;预览实时跟随主题
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {LAYOUTS.map(({ id, label }) => (
          <LayoutPreviewCard
            key={id}
            templateId={id}
            label={label}
            active={activeLayout === id}
            theme={theme}
            onPick={onPick}
          />
        ))}
      </div>
    </div>
  );
}
