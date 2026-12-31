/**
 * 预制幻灯片主题体系(11 套同色系柔渐变):配色 + 每版式装饰。
 *
 * 设计语言(2026-09-20 终裁):整页铺「同色系柔渐变 wash」背景板(theme.wash,
 * 135° 深→浅满铺),内容容器走白卡(themeScheme.bg2→card,缺省 #FFFFFF,
 * 深色主题给提亮深灰),装饰只做「描边级点缀」——角落柔圆、细引线、卡顶条;
 * 硬边大色带(内容页标题带/封面底渐变带/y706 收口条/agenda 左缘条/
 * sectionHeader 右竖条/timeline 底带)全部退役。唯一饱和页 = sectionHeader
 * (满铺 primary→accent,模板文字改白)。渐变导出 OOXML a:gsLst + a:lin,
 * PowerPoint 原生可编辑。
 *
 * ── z 序隐性契约(勿破坏)──
 * decorationsFor 的 wash 恒为 under 首位;用户经「背景」面板应用的填充形状
 * (id="kb-bg-fill",见 SlidesBackgroundFill)在 pptxLayoutSwitch 中被置于
 * index 0,applyThemeDecorationsIdempotent 重排后顺序 = [wash, kb-bg-fill,
 * 模板元素…]——用户填充盖过 wash、模板内容盖过填充。任何把 wash 排到
 * kb-bg-fill 之后的改动,都会让主题 wash 覆盖用户自选背景。
 */

import { createShapeElement } from "pptx-react-viewer";

import type { LintElement, LintSlide } from "./pptxLint";

export interface SlideTheme {
	id: string;
	name: string;
	/** 主色:装饰/模板 accent1;sectionHeader 满铺深端 */
	primary: string;
	/** 点缀色:accent2;sectionHeader 满铺浅端 */
	accent: string;
	/** 页面底色(wash 未命中时的兜底识别色) */
	background: string;
	/** 文字色 */
	text: string;
	/** 内容容器卡色(bg2;缺省 #FFFFFF,深色主题给提亮深灰) */
	card?: string;
	/** 整页背景板 wash:满铺线性渐变 [深端, 浅端],135° 深→浅 */
	wash?: [string, string];
}

/**
 * wash[0](深端)2026-09-20 统一调深一档:浅色主题整体 ×0.92 亮度、水墨夜 ×0.85,
 * 两端色差从近不可辨(相对亮度差 ~0.09-0.13)拉到肉眼可见的斜向柔渐变(~0.23-0.26)。
 * 逐套新 wash[0] 及 text↔wash[0] WCAG 对比度(全部 ≥4.5,公式自查):
 *   青屿   #E0F2EC→#CEDFD9  9.9 : 1   远山 #E2EAF4→#D0D7E0  9.4 : 1
 *   杏仁   #F2E3D5→#DFD1C4 10.0 : 1   丁香 #E9E4F6→#D6D2E2 10.1 : 1
 *   抹茶   #E5EEDD→#D3DBCB  9.8 : 1   黛蓝 #E1E7F0→#CFD5DD 10.5 : 1
 *   朱砂   #F3DFD7→#E0CDC6 10.7 : 1   星野 #E3E6F8→#D1D4E4 10.7 : 1
 *   素笺   #EFE6DA→#DCD4C9 10.6 : 1   蜜桃 #F7E1E3→#E3CFD1 10.2 : 1
 *   水墨夜 #1F232B→#1A1E25 14.1 : 1(浅色端不动的 wash[1] 保持原值)
 */
export const SLIDE_THEMES: SlideTheme[] = [
	{ id: "qingyu", name: "青屿", primary: "#0B6B5D", accent: "#6FD8BF", background: "#F2FAF7", text: "#12332D", wash: ["#CEDFD9", "#F2FAF7"] },
	{ id: "yuanshan", name: "远山", primary: "#3D5A80", accent: "#9AB4D6", background: "#F3F6FA", text: "#1E2E45", wash: ["#D0D7E0", "#F3F6FA"] },
	{ id: "xingren", name: "杏仁", primary: "#994A26", accent: "#D9A47E", background: "#FAF4ED", text: "#3A2114", wash: ["#DFD1C4", "#FAF4ED"] },
	{ id: "dingxiang", name: "丁香", primary: "#5B4A9E", accent: "#AB9ED8", background: "#F6F4FB", text: "#2A2145", wash: ["#D6D2E2", "#F6F4FB"] },
	{ id: "mocha", name: "抹茶", primary: "#47683C", accent: "#9DBB8F", background: "#F4F8F0", text: "#22301C", wash: ["#D3DBCB", "#F4F8F0"] },
	{ id: "dailan", name: "黛蓝", primary: "#2F4470", accent: "#8FA3C8", background: "#F2F5F9", text: "#1A2438", wash: ["#CFD5DD", "#F2F5F9"] },
	{ id: "zhusha", name: "朱砂", primary: "#9E3B2F", accent: "#D08A76", background: "#FAF2EE", text: "#38150F", wash: ["#E0CDC6", "#FAF2EE"] },
	{ id: "xingye", name: "星野", primary: "#3A4AC2", accent: "#8E97E0", background: "#F3F4FC", text: "#191E4D", wash: ["#D1D4E4", "#F3F4FC"] },
	{ id: "sujian", name: "素笺", primary: "#6B4F3F", accent: "#BCA28E", background: "#F9F6F0", text: "#2E211A", wash: ["#DCD4C9", "#F9F6F0"] },
	{ id: "mitao", name: "蜜桃", primary: "#C25B63", accent: "#EDA7AB", background: "#FCF3F4", text: "#43181C", wash: ["#E3CFD1", "#FCF3F4"] },
	{ id: "ink-night", name: "水墨夜", primary: "#8FA0B5", accent: "#C98A5E", background: "#23272E", text: "#E8ECF2", card: "#303743", wash: ["#1A1E25", "#2B313B"] },
];

export const DEFAULT_THEME_ID = SLIDE_THEMES[0].id;

export function themeById(id: string | undefined | null): SlideTheme | null {
	if (!id) return null;
	return SLIDE_THEMES.find((t) => t.id === id) ?? null;
}

export function themeScheme(theme: SlideTheme): Record<string, string> {
	return {
		accent1: theme.primary,
		accent2: theme.accent,
		accent3: theme.primary,
		accent4: theme.accent,
		accent5: theme.primary,
		accent6: theme.accent,
		tx1: theme.text,
		tx2: theme.text,
		bg1: theme.background,
		// 白卡核心:内核模板内容容器统一填 bg2(此前映射成页面底色 → 容器隐形),
		// 现映射卡色(缺省 #FFFFFF,深色主题给提亮深灰),内容卡在 wash 上自然浮出。
		bg2: theme.card ?? "#FFFFFF",
	};
}

type Rect = { x: number; y: number; w: number; h: number };

const CANVAS_W = 1280;
const CANVAS_H = 720;

function rect(r: Rect, fill: Record<string, unknown>): LintElement {
	return createShapeElement("rect", {
		x: r.x,
		y: r.y,
		width: r.w,
		height: r.h,
		fill: fill as never,
	}) as unknown as LintElement;
}

function ellipse(color: string, r: Rect, opacity: number): LintElement {
	return createShapeElement("ellipse", {
		x: r.x,
		y: r.y,
		width: r.w,
		height: r.h,
		fill: { type: "solid", color, opacity },
	}) as unknown as LintElement;
}

type GradStop = { color: string; position: number; opacity?: number };

/** 线性渐变填充(导出 OOXML a:gsLst + a:lin,PowerPoint 原生可编辑)。
 *  stops position 是内核 0~100 百分比刻度(vendor toCssGradientStop 按 0-100
 *  钳制后拼 "%";OOXML 导出 /100×1e5)——传 0/1 会塌缩成 1% 边+纯色,必须 0/100。 */
function gradFill(angle: number, stops: GradStop[]): Record<string, unknown> {
	return { type: "gradient", angle, gradientType: "linear", stops };
}

/** 每类版式的装饰;坐标 1280×720 px。under=z 置底(垫在模板元素后),over=盖在模板元素上。
 *  under 首位恒为满铺背景(sectionHeader=primary→accent 饱和铺,其余=wash 柔渐变,
 *  z 序契约见文件头注释);点缀只做描边级(柔圆/引线/顶条),正文落位
 *  (内核 buildXxxSlide,EMU→px ×0.105):封面标题 y241~378/副标题至 y≈485;
 *  封底联系行至 y≈503;内容页标题区 y44~139。 */
function decorationsFor(layout: string, theme: SlideTheme, slide: LintSlide): { under: LintElement[]; over: LintElement[] } {
	const under: LintElement[] = [];
	const over: LintElement[] = [];
	// 满铺背景:sectionHeader 唯一饱和页(primary→accent),其余版式铺同色系柔 wash。
	// theme 无 wash(防御:手拼主题/旧数据)则跳过,页面回落 theme.background 纯底。
	if (layout === "sectionHeader") {
		under.push(
			rect({ x: 0, y: 0, w: CANVAS_W, h: CANVAS_H }, gradFill(135, [
				{ color: theme.primary, position: 0 },
				{ color: theme.accent, position: 100 },
			])),
		);
	} else if (theme.wash) {
		under.push(
			rect({ x: 0, y: 0, w: CANVAS_W, h: CANVAS_H }, gradFill(135, [
				{ color: theme.wash[0], position: 0 },
				{ color: theme.wash[1], position: 100 },
			])),
		);
	}
	switch (layout) {
		case "sectionHeader": {
			// 饱和页白字:模板文字元素(编号/标题/说明)改白,保证满铺渐变上可读。
			// 说明(Caption)同样直接纯白——内核 textStyle 无透明度通道,不做 80% 近似。
			slide.elements.forEach((el) => {
				const name = (el as { name?: string }).name;
				if (name === "Section Number" || name === "Section Title" || name === "Section Caption") {
					el.textStyle = { ...el.textStyle, color: "#FFFFFF" };
				}
			});
			break;
		}
		case "title": {
			// 封面:右上柔圆
			under.push(ellipse(theme.primary, { x: 1020, y: 56, w: 200, h: 200 }, 0.14));
			break;
		}
		case "closing": {
			// 封底:左下柔圆(联系行最低 y≈503,柔圆垫底不压可读性)
			under.push(ellipse(theme.accent, { x: 80, y: 470, w: 200, h: 200 }, 0.16));
			break;
		}
		case "quote": {
			// 左引线(引文区 y190 起,加粗到 8px)+ 右上柔圆
			under.push(
				rect({ x: 72, y: 190, w: 8, h: 300 }, { type: "solid", color: theme.accent }),
				ellipse(theme.primary, { x: 1020, y: 56, w: 200, h: 200 }, 0.12),
			);
			break;
		}
		case "blank":
		case "agenda":
			// 纯 wash;目录行白卡自现,无额外点缀
			break;
		case "titleAndContent":
			// 右下柔圆
			under.push(ellipse(theme.primary, { x: 1100, y: 550, w: 170, h: 170 }, 0.1)); // 底边压线 720,越界会被 lint 拦
			break;
		case "titleOnly":
			// 右下柔圆(accent)
			under.push(ellipse(theme.accent, { x: 1100, y: 550, w: 170, h: 170 }, 0.12)); // 底边压线 720
			break;
		case "twoContent":
			// 中缝细线盖顶(内核左右栏:左 48~623 / 右 657~1232,缝中点 x≈640)
			over.push(rect({ x: 639, y: 150, w: 2, h: 480 }, { type: "solid", color: theme.accent, opacity: 0.45 }));
			break;
		case "comparison": {
			// 两张列头卡各 4px 顶条(over):内核 buildComparisonSlide 几何已核实——
			// 头卡 roundRect y=1720000EMU≈180.6px、高≈73.5px,左卡 x=48 / 右卡 x=656.8、宽≈575.2px;
			// 这里锚定页上 Left/Right Header 元素实际位置,锚不到(任意页误判)则跳过。
			slide.elements.forEach((el) => {
				const name = (el as { name?: string }).name;
				if (name !== "Left Header" && name !== "Right Header") return;
				if (typeof el.x !== "number" || typeof el.y !== "number" || typeof el.width !== "number") return;
				over.push(rect({ x: el.x, y: el.y, w: el.width, h: 4 }, { type: "solid", color: name === "Left Header" ? theme.primary : theme.accent }));
			});
			break;
		}
		case "keyMetrics": {
			// 指标卡顶条:贴在模板 Metric Tile 形状上沿(数据卡锚点),需盖在卡上 → over
			slide.elements.forEach((el) => {
				const m = ((el as { name?: string }).name ?? "").match(/^Metric Tile (\d+)$/);
				if (!m) return;
				if (typeof el.x !== "number" || typeof el.y !== "number" || typeof el.width !== "number" || typeof el.height !== "number") return;
				over.push(rect({ x: el.x, y: el.y, w: el.width, h: 6 }, { type: "solid", color: theme.primary, opacity: 0.95 }));
			});
			break;
		}
		case "timeline": {
			// 节点连线:找模板时间线圆点(等宽等高的 shape),按 x 排序连 3px 线(垫底,圆点压线上)
			const dots = slide.elements
				.filter((el) => {
					if (el.type !== "shape") return false;
					return typeof el.width === "number" && typeof el.height === "number" && Math.abs(el.width - el.height) < 2 && el.width >= 12 && el.width <= 48;
				})
				.sort((a, b) => (a.x ?? 0) - (b.x ?? 0));
			const first = dots[0];
			const last = dots[dots.length - 1];
			if (dots.length >= 2 && typeof first?.x === "number" && typeof last?.x === "number" && typeof first?.y === "number" && typeof first?.height === "number") {
				const y = first.y + first.height / 2 - 1.5;
				under.push(rect({ x: first.x + (first.width ?? 0) / 2, y, w: last.x + (last.width ?? 0) / 2 - (first.x + (first.width ?? 0) / 2), h: 3 }, { type: "solid", color: theme.accent, opacity: 0.75 }));
			}
			break;
		}
		default:
			// 未知版式(存量页无 kb-layout 标记等):仅 wash 兜底
			break;
	}
	return { under, over };
}

/** 给已填充内容的模板页叠加主题装饰(under 垫底 / over 盖顶)。 */
export function applyThemeDecorations(slide: LintSlide, layout: string, theme: SlideTheme): void {
	const { under, over } = decorationsFor(layout, theme, slide);
	slide.elements = [...under, ...slide.elements, ...over];
}

/* ── 编辑器侧「真换装」:幂等的装饰清理/重铺 ──────────────────────────
 * 主题胶囊点击时对已有页换装:装饰元素带 kb-decor 标记(id+name),先清后铺,
 * 反复换主题不翻倍;用户自绘元素无标记,永不被清。layout 记录在 slide.name
 * (kb-layout:<id>,两个插入点负责写入),无记录的存量页走 default 兜底。 */

export const THEME_DECOR_ID_PREFIX = "kb-decor-";
export const THEME_DECOR_NAME_PREFIX = "kb-decor:";
export const THEME_LAYOUT_NAME_PREFIX = "kb-layout:";

export function layoutOfSlide(slide: { name?: string }): string {
	const m = (slide.name ?? "").match(new RegExp(`^${THEME_LAYOUT_NAME_PREFIX}(.+)$`));
	return m ? m[1] : "";
}

/** 旧数据兼容:无 kb-layout 标记的存量页按内核模板元素名推断版式
 *  (内核 buildXxxSlide 给每个模板元素写死 name,如 "Closing Title"/"Section Panel")。 */
export function inferSlideLayout(slide: { elements?: Array<{ name?: string }> }): string {
	const names = (slide.elements ?? []).map((el) => (typeof el?.name === "string" ? el.name : ""));
	const has = (s: string) => names.some((n) => n.includes(s));
	if (has("Section Panel") || has("Section Number")) return "sectionHeader";
	if (has("Closing Title") || has("Contact")) return "closing";
	if (has("Metric Tile")) return "keyMetrics";
	if (has("Agenda Number") || has("Agenda Item")) return "agenda";
	if (has("Milestone Marker") || has("Milestone Label")) return "timeline";
	if (has("Quote Mark") || has("Attribution")) return "quote";
	if (has("optionA Body") || has("optionA Header")) return "comparison";
	if (has("Left Content") || has("Right Content")) return "twoContent";
	if (has("Subtitle")) return "title";
	if (has("Content")) return "titleAndContent";
	if (has("Title")) return "titleOnly";
	return "";
}

function isThemeDecoration(el: LintElement): boolean {
	return (
		(typeof el.id === "string" && el.id.startsWith(THEME_DECOR_ID_PREFIX)) ||
		(typeof el.name === "string" && el.name.startsWith(THEME_DECOR_NAME_PREFIX))
	);
}

/** 移除页上全部主题装饰元素(幂等清理),返回剩余元素。 */
export function stripThemeDecorations(slide: LintSlide): LintElement[] {
	return slide.elements.filter((el) => !isThemeDecoration(el));
}

/** 清旧装饰 → 铺新装饰(id/name 双标记,幂等)。 */
export function applyThemeDecorationsIdempotent(slide: LintSlide, layout: string, theme: SlideTheme): void {
	const rest = stripThemeDecorations(slide);
	const { under, over } = decorationsFor(layout, theme, slide);
	const mark = (el: LintElement, k: number) => {
		el.id = `${THEME_DECOR_ID_PREFIX}${theme.id}-${k}`;
		(el as { name?: string }).name = `${THEME_DECOR_NAME_PREFIX}${theme.id}`;
		return el;
	};
	slide.elements = [...under.map(mark), ...rest, ...over.map(mark)];
}
