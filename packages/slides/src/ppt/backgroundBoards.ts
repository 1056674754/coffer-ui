/**
 * KB 幻灯片·「背景板」引擎:16 块预制背景板(极光/网格/HUD 边框等)。
 *
 * 设计稿 = 颜色配方(v2 HTML 提案,owner 全票通过)。每块板子双形态:
 *   - shapes 板(10 块):拆成内核形状元素组(rect/ellipse + 渐变填充),
 *     落进幻灯片后 PowerPoint 原生可编辑;
 *   - canvas 板(6 块):程序化图案(扫描线/点阵/波浪等形状内核画不出),
 *     现绘 1280×720 PNG,以单个 image 元素落页。
 *
 * ── 与内核(pptx-react-viewer)渲染契约,逐条从 vendor dist 核实 ──────────
 *  1. 渐变 stop position 在内核模型里是 0~100 百分比刻度
 *     (buildGradientCss→toCssGradientStop 按 0-100 钳制后拼 "%";
 *     extractGradientStops 把 OOXML @_pos/1e5×100)。本模块内部一律 0~1,
 *     出口 toKernelFill 统一 ×100。
 *  2. 线性渐变 angle 是 OOXML 刻度(0=左→右,顺时针);且默认 scaled(非正方形
 *     包围盒会被 adjustLinearGradientAngle 做 atan2(h·sinθ, w·cosθ) 宽高修正)。
 *     设计稿角度全是 CSS 刻度,ooxmlAngleFor 负责换算+反修正。
 *  3. 径向渐变(gradientType:"radial",无 fillToRect)在 DOM 编辑器渲染为
 *     radial-gradient(circle at 50% 50%)= farthest-corner 半径 hypot(w,h)/2,
 *     中心=形状中心。RADIAL_END=1/√2 让 alpha 在内切圆(=标称半径 r)处归零,
 *     缩略图与编辑器两边一致;光雾一律用 rect 载体(渐变到 0 后裁剪边不可见)。
 *  4. stop opacity 内核全链支持(DOM 合成 rgba token / OOXML 导出 a:alpha)。
 *  5. image 元素 createImageElement 未导出,按内核字段形状纯对象构造
 *     ({type:"image",id,x,y,width,height,imageData})。
 *
 * ── 通道契约 ─────────────────────────────────────────────
 *  板子元素并入既有 kb-bg-fill 填充通道家族(SlidesBackgroundFill):
 *  id=`kb-bg-fill-b${i}`、name=`kb-bg-fill:board:${board.id}`。应用前先剥掉
 *  全部 kb-bg-fill 家族元素(含旧版纯渐变填充 id="kb-bg-fill"),幂等不翻倍;
 *  插入位置 = 开头连续 kb-decor 装饰(wash 等)之后、其余元素之前——垫在模板
 *  内容之下、主题 wash 之上(与 pptxThemes 文件头的 z 序隐性契约一致)。
 *  tone=dark 板把页内全部文字改 #FFFFFF,light 板改回 theme.text;
 *  deep 板额外把 slide.backgroundColor 钉成 #171B26。
 */
import { createShapeElement } from "pptx-react-viewer";

import { SLIDE_H, SLIDE_W, type LintElement, type LintSlide } from "./pptxLint";
import { THEME_DECOR_ID_PREFIX, THEME_DECOR_NAME_PREFIX, type SlideTheme } from "./pptxThemes";

/* ── 公共类型 ─────────────────────────────────────────── */

export interface BackgroundBoard {
	/** kebab id(持久化标记的一部分,勿改名) */
	id: string;
	/** 中文名(面板展示) */
	name: string;
	/** dark=应用时页内全部 text 元素改 #FFFFFF;light=改回 theme.text */
	tone: "light" | "dark";
	/** shapes=内核形状组(可编辑);canvas=现绘 PNG image 元素 */
	render: "shapes" | "canvas";
	/** 缩略图/应用共用的 canvas 绘制;全部几何用 w/h 分数,任意尺寸密度一致 */
	draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: SlideTheme) => void;
	/** shapes 板:返回按 1280×720 的元素组(canvas 板无此函数) */
	buildElements?: (t: SlideTheme) => LintElement[];
}

/** 板子元素 id 前缀(并入 kb-bg-fill 家族,strip 家族时一并剥掉) */
export const BOARD_ELEMENT_ID_PREFIX = "kb-bg-fill";
/** 板子元素 name 标记前缀,后接 board id */
export const BOARD_NAME_PREFIX = "kb-bg-fill:board:";

/* ── 色值工具(文件内私有) ─────────────────────────────── */

function hexToRgb(hex: string): [number, number, number] {
	let h = hex.replace("#", "");
	if (h.length === 3) h = h.split("").map((ch) => ch + ch).join("");
	return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** a 覆盖 b 的 t 比例:结果 = a·t + b·(1-t)(α 合成的简化,配方便读) */
function mix(a: string, b: string, t: number): string {
	const [r1, g1, b1] = hexToRgb(a);
	const [r2, g2, b2] = hexToRgb(b);
	const ch = (x: number, y: number) => Math.round(x * t + y * (1 - t));
	const rgb = [ch(r1, r2), ch(g1, g2), ch(b1, b2)];
	return `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

function rgba(hex: string, alpha: number): string {
	const [r, g, b] = hexToRgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function luminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex);
	return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** 画布底 c:浅色主题用纯白,深色主题(background 亮度<0.5)沿用 theme.background */
function canvasOf(t: SlideTheme): string {
	return luminance(t.background) > 0.5 ? "#FFFFFF" : t.background;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/* ── 形状配方模型(shapes 板的单一事实源:draw 与 buildElements 同源) ── */

/** 内部 0~1 刻度;出口 ×100 转内核 0~100 刻度 */
interface StopSpec {
	color: string;
	position: number;
	alpha: number;
}

type FillSpec =
	| { kind: "solid"; color: string; alpha: number }
	/** angle 为 CSS 刻度(设计稿口径;出口换算 OOXML 并做 scaled 反修正) */
	| { kind: "linear"; angle: number; stops: StopSpec[] }
	/** 中心=形状中心;farthest-corner 半径下 alpha 在 1/√2(内切圆)处归零 */
	| { kind: "radial"; stops: StopSpec[] };

interface StrokeSpec {
	color: string;
	width: number;
	alpha: number;
}

/** 几何一律 1280×720 规范画布 px;缩略图按 w/1280、h/720 等比缩放 */
interface PieceSpec {
	shape: "rect" | "ellipse";
	x: number;
	y: number;
	w: number;
	h: number;
	/** 顺时针度数(与内核 rotation 同口径) */
	rotation?: number;
	fill: FillSpec;
	stroke?: StrokeSpec;
}

/** 正方形包围盒 farthest-corner 半径下,内切圆(=光雾标称半径 r)的 stop 位置 */
const RADIAL_END = 1 / Math.SQRT2;

/** 光雾 blob:中心 (cx,cy)、标称半径 r,颜色 alpha 从中心到 r 线性归零 */
function glow(color: string, alpha: number, cx: number, cy: number, r: number): PieceSpec {
	return {
		shape: "rect",
		x: cx - r,
		y: cy - r,
		w: 2 * r,
		h: 2 * r,
		fill: {
			kind: "radial",
			stops: [
				{ color, position: 0, alpha },
				{ color, position: RADIAL_END, alpha: 0 },
				{ color, position: 1, alpha: 0 },
			],
		},
	};
}

/** 实心小圆点(星点/节点) */
function dot(color: string, alpha: number, cx: number, cy: number, d: number): PieceSpec {
	return { shape: "ellipse", x: cx - d / 2, y: cy - d / 2, w: d, h: d, fill: { kind: "solid", color, alpha } };
}

/** 发丝线:水平渐隐;stops 给各位置 alpha;height 为线厚 */
function hairline(color: string, y: number, h: number, stops: Array<[number, number]>): PieceSpec {
	return {
		shape: "rect",
		x: 0,
		y,
		w: SLIDE_W,
		h,
		fill: { kind: "linear", angle: 90, stops: stops.map(([position, a]) => ({ color, position, alpha: a })) },
	};
}

/* ── PieceSpec → 内核元素(导出 OOXML 可编辑) ─────────── */

/**
 * CSS 角度 → 内核 OOXML 角度。内核 DOM 渲染对非正方形包围盒默认做 scaled
 * 宽高修正 θ'=atan2(h·sinθ, w·cosθ);要得到几何 CSS 角度 cssDeg,需反解
 * θ=atan2(w·sinφ, h·cosφ),φ=cssDeg-90。正方形时退化为 φ 本身。
 */
function ooxmlAngleFor(cssDeg: number, w: number, h: number): number {
	const phi = ((cssDeg - 90) % 360 + 360) % 360;
	const rad = (phi * Math.PI) / 180;
	const theta = (Math.atan2(w * Math.sin(rad), h * Math.cos(rad)) * 180) / Math.PI;
	return ((theta % 360) + 360) % 360;
}

function toKernelFill(f: FillSpec, w: number, h: number): Record<string, unknown> {
	if (f.kind === "solid") {
		return f.alpha < 1 ? { type: "solid", color: f.color, opacity: f.alpha } : { type: "solid", color: f.color };
	}
	const stops = f.stops.map((s) => ({
		color: s.color,
		position: Math.round(s.position * 1000) / 10,
		...(s.alpha < 1 ? { opacity: s.alpha } : {}),
	}));
	if (f.kind === "radial") return { type: "gradient", gradientType: "radial", stops };
	return { type: "gradient", angle: ooxmlAngleFor(f.angle, w, h), gradientType: "linear", stops };
}

function piecesToElements(pieces: PieceSpec[]): LintElement[] {
	return pieces.map((p) => {
		const el = createShapeElement(p.shape, {
			x: p.x,
			y: p.y,
			width: p.w,
			height: p.h,
			rotation: p.rotation,
			fill: toKernelFill(p.fill, p.w, p.h) as never,
			...(p.stroke ? { stroke: { color: p.stroke.color, width: p.stroke.width, opacity: p.stroke.alpha < 1 ? p.stroke.alpha : undefined } } : {}),
		}) as unknown as LintElement;
		return el;
	});
}

/* ── PieceSpec → canvas(缩略图;与内核渲染同几何语义) ─── */

function toCanvasPaint(ctx: CanvasRenderingContext2D, f: FillSpec, x: number, y: number, w: number, h: number): string | CanvasGradient {
	if (f.kind === "solid") return rgba(f.color, f.alpha);
	if (f.kind === "radial") {
		// circle at 50% 50% = farthest-corner,同内核 DOM radial
		const cx = x + w / 2;
		const cy = y + h / 2;
		const r = Math.hypot(w, h) / 2;
		const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
		for (const s of f.stops) g.addColorStop(clamp01(s.position), rgba(s.color, s.alpha));
		return g;
	}
	// CSS linear-gradient 语义:几何角度,渐变线长度铺满包围盒
	const rad = (f.angle * Math.PI) / 180;
	const dx = Math.sin(rad);
	const dy = -Math.cos(rad);
	const half = (Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))) / 2;
	const cx = x + w / 2;
	const cy = y + h / 2;
	const g = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
	for (const s of f.stops) g.addColorStop(clamp01(s.position), rgba(s.color, s.alpha));
	return g;
}

function renderPieces(ctx: CanvasRenderingContext2D, w: number, h: number, pieces: PieceSpec[]): void {
	const sx = w / SLIDE_W;
	const sy = h / SLIDE_H;
	for (const p of pieces) {
		const px = p.x * sx;
		const py = p.y * sy;
		const pw = p.w * sx;
		const ph = p.h * sy;
		ctx.save();
		if (p.rotation) {
			ctx.translate(px + pw / 2, py + ph / 2);
			ctx.rotate((p.rotation * Math.PI) / 180);
			ctx.translate(-(px + pw / 2), -(py + ph / 2));
		}
		ctx.beginPath();
		if (p.shape === "ellipse") ctx.ellipse(px + pw / 2, py + ph / 2, pw / 2, ph / 2, 0, 0, Math.PI * 2);
		else ctx.rect(px, py, pw, ph);
		ctx.fillStyle = toCanvasPaint(ctx, p.fill, px, py, pw, ph);
		ctx.fill();
		if (p.stroke) {
			ctx.strokeStyle = rgba(p.stroke.color, p.stroke.alpha);
			ctx.lineWidth = p.stroke.width * sx;
			ctx.stroke();
		}
		ctx.restore();
	}
}

/* ── canvas 板共用绘制原语(角度=CSS 刻度,几何=w/h 分数) ── */

/** 满铺线性底:css 角度 + (颜色,alpha) 渐变段 */
function baseLinear(ctx: CanvasRenderingContext2D, w: number, h: number, cssAngle: number, stops: Array<[string, number, number]>): void {
	ctx.fillStyle = toCanvasPaint(
		ctx,
		{ kind: "linear", angle: cssAngle, stops: stops.map(([color, position, alpha]) => ({ color, position, alpha })) },
		0,
		0,
		w,
		h,
	);
	ctx.fillRect(0, 0, w, h);
}

/** 相对线宽:规范画布 1px 在任意尺寸下的等比值(下限防缩略图细线消失) */
function hairWidth(w: number, px: number): number {
	return Math.max((px * w) / SLIDE_W, 0.35);
}

/* ── 16 块板子(表序;配方抄 v2 设计稿) ────────────────── */

const W = SLIDE_W;
const H = SLIDE_H;

function shapesBoard(
	id: string,
	name: string,
	tone: "light" | "dark",
	pieces: (t: SlideTheme) => PieceSpec[],
): BackgroundBoard {
	return {
		id,
		name,
		tone,
		render: "shapes",
		draw: (ctx, w, h, t) => renderPieces(ctx, w, h, pieces(t)),
		buildElements: (t) => markBoardElements(piecesToElements(pieces(t)), id),
	};
}

function canvasBoard(id: string, name: string, tone: "light" | "dark", draw: BackgroundBoard["draw"]): BackgroundBoard {
	return { id, name, tone, render: "canvas", draw };
}

/* aurora 极光:底 + 三团径向光雾 */
const aurora = shapesBoard("aurora", "极光", "light", (t) => {
	const c = canvasOf(t);
	return [
		{ shape: "rect", x: 0, y: 0, w: W, h: H, fill: { kind: "solid", color: c, alpha: 1 } },
		glow(t.accent, 0.46, 0.2 * W, 0.28 * H, 0.38 * W),
		glow(t.primary, 0.38, 0.82 * W, 0.2 * H, 0.44 * W),
		glow(t.accent, 0.24, 0.55 * W, 0.98 * H, 0.52 * W),
	];
});

/* mesh 网状渐变:底 + 四团部分矩形径向色斑(各占自身包围盒,不叠成一片) */
const mesh = shapesBoard("mesh", "网状渐变", "light", (t) => {
	const c = canvasOf(t);
	return [
		{ shape: "rect", x: 0, y: 0, w: W, h: H, fill: { kind: "solid", color: c, alpha: 1 } },
		glow(t.primary, 0.3, 0.1 * W, 0.16 * H, 0.58 * W),
		glow(t.accent, 0.48, 0.9 * W, 0.1 * H, 0.5 * W),
		glow(t.primary, 0.18, 0.72 * W, 0.96 * H, 0.64 * W),
		glow(t.accent, 0.2, 0.38 * W, 0.62 * H, 0.4 * W),
	];
});

/* horizon 晨光地平线:顶部晨光 wash + 底部径向辉光 + 发丝地平线 */
const horizon = shapesBoard("horizon", "晨光地平线", "light", (t) => {
	const c = canvasOf(t);
	return [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 180,
				stops: [
					{ color: t.primary, position: 0, alpha: 0.08 },
					{ color: c, position: 0.55, alpha: 1 },
					{ color: c, position: 1, alpha: 1 },
				],
			},
		},
		{
			// 底部大矩形径向:中心 (0.5w,1.2h) r=1.35w,贴底铺辉光
			shape: "rect",
			x: 0.5 * W - 1.35 * W,
			y: 1.2 * H - 1.35 * W,
			w: 2.7 * W,
			h: 2.7 * W,
			fill: {
				kind: "radial",
				stops: [
					{ color: t.accent, position: 0, alpha: 0.55 },
					{ color: t.primary, position: 0.45, alpha: 0.24 },
					{ color: t.primary, position: RADIAL_END, alpha: 0 },
					{ color: t.primary, position: 1, alpha: 0 },
				],
			},
		},
		hairline(t.accent, 0.73 * H - 0.75, 1.5, [
			[0, 0],
			[0.5, 0.75],
			[1, 0],
		]),
	];
});

/* rays 放射光束:角落光晕 + 斜向底 + 12 条细光束(自右上角放射) */
const rays = shapesBoard("rays", "放射光束", "light", (t) => {
	const c = canvasOf(t);
	const pieces: PieceSpec[] = [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 135,
				stops: [
					{ color: t.primary, position: 0, alpha: 0.15 },
					{ color: c, position: 0.68, alpha: 1 },
					{ color: c, position: 1, alpha: 1 },
				],
			},
		},
		// 设计稿未给角落光晕半径,取 0.55w(与 12 束窗口相称的柔晕)
		glow(t.accent, 0.34, 0.86 * W, 0.08 * H, 0.55 * W),
	];
	const cx = 0.92 * W;
	const cy = 0.04 * H;
	const len = 1.15 * W;
	const bw = 0.006 * W;
	for (let i = 0; i < 12; i++) {
		// CSS conic 208°..332° 均布;内核 rotation=顺时针自东=conic-90
		const conic = 208 + (i * 124) / 11;
		pieces.push({
			shape: "rect",
			x: cx - len / 2,
			y: cy - bw / 2,
			w: len,
			h: bw,
			rotation: ((conic - 90) % 360 + 360) % 360,
			fill: {
				kind: "linear",
				angle: 90,
				stops: [
					{ color: t.primary, position: 0, alpha: 0 },
					{ color: t.primary, position: 0.5, alpha: 0.22 },
					{ color: t.primary, position: 1, alpha: 0 },
				],
			},
		});
	}
	return pieces;
});

/* full 满铺饱和:primary→mix→accent 满屏 + 右上白 bloom(dark) */
const full = shapesBoard("full", "满铺饱和", "dark", (t) => {
	return [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 132,
				stops: [
					{ color: t.primary, position: 0, alpha: 1 },
					{ color: mix(t.primary, t.accent, 0.55), position: 0.68, alpha: 1 },
					{ color: t.accent, position: 1, alpha: 1 },
				],
			},
		},
		glow("#FFFFFF", 0.32, 0.82 * W, 0.08 * H, 0.85 * W),
	];
});

/* duo 斜切双色:左右各一渐变半场(c 预混)+ 居中白光缝 */
const duo = shapesBoard("duo", "斜切双色", "light", (t) => {
	const c = canvasOf(t);
	const left = mix(t.primary, c, 0.24);
	const right = mix(t.accent, c, 0.32);
	return [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 118,
				stops: [
					{ color: left, position: 0, alpha: 1 },
					{ color: left, position: 0.47, alpha: 0 },
					{ color: left, position: 1, alpha: 0 },
				],
			},
		},
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 118,
				stops: [
					{ color: right, position: 0, alpha: 0 },
					{ color: right, position: 0.53, alpha: 0 },
					{ color: right, position: 1, alpha: 1 },
				],
			},
		},
		{
			// 切缝白光:居中 49.2%w,竖 2px,斜 9°,上/下端渐隐
			shape: "rect",
			x: 0.492 * W - 1,
			y: 0,
			w: 2,
			h: H,
			rotation: 9,
			fill: {
				kind: "linear",
				angle: 180,
				stops: [
					{ color: "#FFFFFF", position: 0, alpha: 0 },
					{ color: "#FFFFFF", position: 0.5, alpha: 0.65 },
					{ color: "#FFFFFF", position: 1, alpha: 0 },
				],
			},
		},
	];
});

/* hud HUD 边框:斜向底 + 四角 L 括号 + 顶发丝线 + 发光点/光晕 */
const hud = shapesBoard("hud", "HUD 边框", "light", (t) => {
	const c = canvasOf(t);
	const armLen = 0.09 * W;
	const armTh = 0.004 * W;
	const insetX = 0.035 * W;
	const insetY = 0.045 * H;
	const pieces: PieceSpec[] = [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 135,
				stops: [
					{ color: t.primary, position: 0, alpha: 0.13 },
					{ color: c, position: 0.66, alpha: 1 },
					{ color: c, position: 1, alpha: 1 },
				],
			},
		},
	];
	// 四角 L 括号:每角两条 rect(横臂+竖臂),臂中心线过角点、向画布内侧伸展
	const corners: Array<[number, number, number, number]> = [
		[insetX, insetY, 1, 1],
		[W - insetX, insetY, -1, 1],
		[insetX, H - insetY, 1, -1],
		[W - insetX, H - insetY, -1, -1],
	];
	for (const [px, py, dxs, dys] of corners) {
		pieces.push({ shape: "rect", x: dxs > 0 ? px : px - armLen, y: py - armTh / 2, w: armLen, h: armTh, fill: { kind: "solid", color: t.primary, alpha: 0.52 } });
		pieces.push({ shape: "rect", x: px - armTh / 2, y: dys > 0 ? py : py - armLen, w: armTh, h: armLen, fill: { kind: "solid", color: t.primary, alpha: 0.52 } });
	}
	pieces.push(
		// 顶发丝线:78% 处渐隐
		hairline(t.primary, 0.11 * H - 0.75, 1.5, [
			[0, 0.34],
			[0.78, 0],
			[1, 0],
		]),
		// 发光点 + 外圈光晕
		dot(t.accent, 1, 0.91 * W, 0.09 * H, 2 * 0.012 * W),
		{
			shape: "ellipse",
			x: 0.91 * W - 0.024 * W,
			y: 0.09 * H - 0.024 * W,
			w: 2 * 0.024 * W,
			h: 2 * 0.024 * W,
			fill: {
				kind: "radial",
				stops: [
					{ color: t.accent, position: 0, alpha: 0.35 },
					{ color: t.accent, position: RADIAL_END, alpha: 0 },
					{ color: t.accent, position: 1, alpha: 0 },
				],
			},
		},
	);
	return pieces;
});

/* circuit 电路走线:斜向底 + 折线走线 + 节点圆(描边) */
const circuit = shapesBoard("circuit", "电路走线", "light", (t) => {
	const c = canvasOf(t);
	const line = 1.5;
	const p = 0.38;
	const a = 0.45;
	const nodeD = 2 * 0.021 * W;
	return [
		{
			shape: "rect",
			x: 0,
			y: 0,
			w: W,
			h: H,
			fill: {
				kind: "linear",
				angle: 200,
				stops: [
					{ color: t.primary, position: 0, alpha: 0.1 },
					{ color: c, position: 0.58, alpha: 1 },
					{ color: c, position: 1, alpha: 1 },
				],
			},
		},
		// 走线:横 y24% (x5%→36%) → 竖 x36% (y24%→41%) → 横 y41% (x36%→59%)
		{ shape: "rect", x: 0.05 * W, y: 0.24 * H - line / 2, w: 0.31 * W, h: line, fill: { kind: "solid", color: t.primary, alpha: p } },
		{ shape: "rect", x: 0.36 * W - line / 2, y: 0.24 * H, w: line, h: 0.17 * H, fill: { kind: "solid", color: t.primary, alpha: p } },
		{ shape: "rect", x: 0.36 * W, y: 0.41 * H - line / 2, w: 0.23 * W, h: line, fill: { kind: "solid", color: t.primary, alpha: p } },
		// accent 竖线 x92% (y58%→72%)
		{ shape: "rect", x: 0.92 * W - line / 2, y: 0.58 * H, w: line, h: 0.14 * H, fill: { kind: "solid", color: t.accent, alpha: a } },
		// 节点圆:描边色区分,填充画布底
		{
			shape: "ellipse",
			x: 0.042 * W - nodeD / 2,
			y: 0.24 * H - nodeD / 2,
			w: nodeD,
			h: nodeD,
			fill: { kind: "solid", color: c, alpha: 1 },
			stroke: { color: t.primary, width: line, alpha: 0.55 },
		},
		{
			shape: "ellipse",
			x: 0.59 * W - nodeD / 2,
			y: 0.41 * H - nodeD / 2,
			w: nodeD,
			h: nodeD,
			fill: { kind: "solid", color: c, alpha: 1 },
			stroke: { color: t.accent, width: line, alpha: 0.6 },
		},
	];
});

/* scan 扫描线(canvas):斜底 + 横向细纹 + 顶部扫光带 */
const scan = canvasBoard("scan", "扫描线", "light", (ctx, w, h, t) => {
	const c = canvasOf(t);
	baseLinear(ctx, w, h, 135, [
		[t.primary, 0, 0.17],
		[c, 1, 1],
	]);
	ctx.fillStyle = rgba(t.primary, 0.08);
	const lw = hairWidth(w, 1);
	for (let y = 0; y < h; y += 0.026 * h) ctx.fillRect(0, y, w, lw);
	const band = 0.26 * h;
	ctx.fillStyle = toCanvasPaint(
		ctx,
		{
			kind: "linear",
			angle: 180,
			stops: [
				{ color: t.accent, position: 0, alpha: 0 },
				{ color: t.accent, position: 0.5, alpha: 0.26 },
				{ color: t.accent, position: 1, alpha: 0 },
			],
		},
		0,
		0,
		w,
		band,
	);
	ctx.fillRect(0, 0, w, band);
});

/* arc 弧光环(canvas):斜底 + 右上大虚线圆 + 实线圆 */
const arc = canvasBoard("arc", "弧光环", "light", (ctx, w, h, t) => {
	const c = canvasOf(t);
	baseLinear(ctx, w, h, 200, [
		[t.accent, 0, 0.18],
		[c, 0.62, 1],
		[c, 1, 1],
	]);
	ctx.save();
	ctx.strokeStyle = rgba(t.primary, 0.36);
	ctx.lineWidth = hairWidth(w, 1.5);
	ctx.setLineDash([hairWidth(w, 6), hairWidth(w, 5)]);
	ctx.beginPath();
	ctx.arc(1.3 * w, 0.01 * h, 0.33 * w, 0, Math.PI * 2);
	ctx.stroke();
	ctx.restore();
	ctx.save();
	ctx.strokeStyle = rgba(t.accent, 0.48);
	ctx.lineWidth = hairWidth(w, 1);
	ctx.beginPath();
	ctx.arc(1.15 * w, 0.11 * h, 0.23 * w, 0, Math.PI * 2);
	ctx.stroke();
	ctx.restore();
});

/* stars 星点:径向柔光 + 8 颗小圆点 */
const stars = shapesBoard("stars", "星点", "light", (t) => {
	const pieces: PieceSpec[] = [glow(t.accent, 0.26, 0.8 * W, 0.16 * H, 0.7 * W)];
	const pts: Array<[number, number]> = [
		[0.18, 0.26],
		[0.34, 0.68],
		[0.52, 0.18],
		[0.66, 0.52],
		[0.8, 0.78],
		[0.9, 0.34],
		[0.12, 0.8],
		[0.44, 0.88],
	];
	const radii = [0.005, 0.004, 0.006, 0.0045, 0.005, 0.004, 0.006, 0.0045];
	const alphas = [0.7, 0.4, 0.55, 0.65, 0.45, 0.6, 0.5, 0.7];
	pts.forEach(([fx, fy], i) => {
		pieces.push(dot(i % 2 ? t.accent : t.primary, alphas[i], fx * W, fy * H, 2 * radii[i] * W));
	});
	return pieces;
});

/* grid 细网格(canvas):斜底 + 横纵细网格线 */
const grid = canvasBoard("grid", "细网格", "light", (ctx, w, h, t) => {
	const c = canvasOf(t);
	baseLinear(ctx, w, h, 135, [
		[t.primary, 0, 0.16],
		[c, 1, 1],
	]);
	ctx.fillStyle = rgba(t.primary, 0.1);
	const lw = hairWidth(w, 1);
	const step = 0.026 * w;
	for (let x = 0; x < w; x += step) ctx.fillRect(x, 0, lw, h);
	for (let y = 0; y < h; y += step) ctx.fillRect(0, y, w, lw);
});

/* dots 点阵(canvas):斜底 + 蜂窝交错点阵 */
const dots = canvasBoard("dots", "点阵", "light", (ctx, w, h, t) => {
	const c = canvasOf(t);
	baseLinear(ctx, w, h, 135, [
		[t.primary, 0, 0.13],
		[c, 1, 1],
	]);
	ctx.fillStyle = rgba(t.primary, 0.26);
	const tile = 0.024 * w;
	const r = 0.24 * tile;
	const yStep = (tile * Math.sqrt(3)) / 2;
	for (let j = 0; j * yStep <= h + r; j++) {
		const xOff = j % 2 ? tile / 2 : 0;
		for (let i = 0; i * tile + xOff <= w + r; i++) {
			ctx.beginPath();
			ctx.arc(i * tile + xOff, j * yStep, r, 0, Math.PI * 2);
			ctx.fill();
		}
	}
});

/* wave 波浪(canvas):斜底 + 三层底部多边形波浪 */
const wave = canvasBoard("wave", "波浪", "light", (ctx, w, h, t) => {
	const c = canvasOf(t);
	baseLinear(ctx, w, h, 160, [
		[mix(t.primary, c, 0.1), 0, 1],
		[mix(t.accent, c, 0.14), 1, 1],
	]);
	const layers: Array<[string, number, Array<[number, number]>]> = [
		[t.accent, 0.34, [
			[0, 0.52],
			[0.24, 0.2],
			[0.5, 0.48],
			[0.76, 0.24],
			[1, 0.44],
		]],
		[t.primary, 0.22, [
			[0, 0.66],
			[0.3, 0.34],
			[0.62, 0.68],
			[1, 0.4],
		]],
		[t.primary, 0.32, [
			[0, 0.7],
			[0.36, 0.4],
			[0.7, 0.76],
			[1, 0.52],
		]],
	];
	for (const [color, alpha, pts] of layers) {
		ctx.fillStyle = rgba(color, alpha);
		ctx.beginPath();
		ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
		for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * w, pts[i][1] * h);
		ctx.lineTo(w, h);
		ctx.lineTo(0, h);
		ctx.closePath();
		ctx.fill();
	}
});

/* cut 斜切几何(canvas,dark):底 + 左平行四边形 + 右上三角 + 切缝白光 */
const cut = canvasBoard("cut", "斜切几何", "dark", (ctx, w, h, t) => {
	const c = canvasOf(t);
	ctx.fillStyle = c;
	ctx.fillRect(0, 0, w, h);
	// 左平行四边形:primary → mix(primary,accent,0.38),沿自身包围盒左→右
	const pw = 0.56 * w;
	ctx.fillStyle = toCanvasPaint(
		ctx,
		{
			kind: "linear",
			angle: 90,
			stops: [
				{ color: t.primary, position: 0, alpha: 1 },
				{ color: mix(t.primary, t.accent, 0.38), position: 1, alpha: 1 },
			],
		},
		0,
		0,
		pw,
		h,
	);
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(pw, 0);
	ctx.lineTo(0.32 * w, h);
	ctx.lineTo(0, h);
	ctx.closePath();
	ctx.fill();
	// 右上三角(四点):accent@0.22
	ctx.fillStyle = rgba(t.accent, 0.22);
	ctx.beginPath();
	ctx.moveTo(0.6 * w, 0);
	ctx.lineTo(w, 0);
	ctx.lineTo(w, 0.44 * h);
	ctx.lineTo(0.84 * w, 0.3 * h);
	ctx.closePath();
	ctx.fill();
	// 切缝白光:沿 (0.56w,0)→(0.32w,h)
	ctx.strokeStyle = rgba("#FFFFFF", 0.6);
	ctx.lineWidth = hairWidth(w, 2);
	ctx.beginPath();
	ctx.moveTo(0.56 * w, 0);
	ctx.lineTo(0.32 * w, h);
	ctx.stroke();
});

/* deep 深空(dark,shapes):backgroundColor 钉 #171B26 + 双光斑 + 发丝线 + 4 白星 */
const deep = shapesBoard("deep", "深空", "dark", (t) => {
	const pieces: PieceSpec[] = [
		glow(t.primary, 0.66, -0.1 * W, -0.12 * H, 0.54 * W),
		glow(t.accent, 0.36, 1.08 * W, 0.78 * H, 0.46 * W),
		hairline(t.accent, 0.22 * H - 0.75, 1.5, [
			[0, 0],
			[0.5, 0.55],
			[1, 0],
		]),
	];
	const starPts: Array<[number, number]> = [
		[0.22, 0.44],
		[0.58, 0.3],
		[0.74, 0.58],
		[0.4, 0.7],
	];
	const starAlphas = [0.8, 0.5, 0.65, 0.55];
	starPts.forEach(([fx, fy], i) => pieces.push(dot("#FFFFFF", starAlphas[i], fx * W, fy * H, 2 * 0.003 * W)));
	return pieces;
});

/** 16 块,按设计稿表序 */
export const BACKGROUND_BOARDS: BackgroundBoard[] = [
	aurora,
	mesh,
	horizon,
	rays,
	full,
	duo,
	hud,
	circuit,
	scan,
	arc,
	stars,
	grid,
	dots,
	wave,
	cut,
	deep,
];

export function boardById(id: string): BackgroundBoard | null {
	return BACKGROUND_BOARDS.find((b) => b.id === id) ?? null;
}

/* ── 应用/检测 ───────────────────────────────────────── */

function markBoardElements(els: LintElement[], boardId: string): LintElement[] {
	return els.map((el, i) => {
		el.id = `${BOARD_ELEMENT_ID_PREFIX}-b${i}`;
		el.name = `${BOARD_NAME_PREFIX}${boardId}`;
		return el;
	});
}

/** kb-bg-fill 家族元素(旧版纯渐变填充 id/name="kb-bg-fill" 与各板子元素) */
function isBgFillFamily(el: LintElement): boolean {
	return (
		(typeof el.id === "string" && el.id.startsWith(BOARD_ELEMENT_ID_PREFIX)) ||
		(typeof el.name === "string" && el.name.startsWith(BOARD_ELEMENT_ID_PREFIX))
	);
}

function isKbDecor(el: LintElement): boolean {
	return (
		(typeof el.id === "string" && el.id.startsWith(THEME_DECOR_ID_PREFIX)) ||
		(typeof el.name === "string" && el.name.startsWith(THEME_DECOR_NAME_PREFIX))
	);
}

function isTextElement(el: LintElement): boolean {
	return typeof el.text === "string" && el.text.trim().length > 0;
}

/**
 * 应用背景板到 slide(不可变:返回元素已就位的新 slide,入参零改动):
 *  1) 剥掉全部 kb-bg-fill 家族元素(含旧版纯渐变填充);
 *  2) shapes 板铺元素组 / canvas 板现绘 PNG 落单个 image 元素,
 *     插在开头连续 kb-decor(wash 等)之后、其余元素之前;
 *  3) tone=dark:全部 text 元素颜色 #FFFFFF;light:改回 theme.text;
 *  4) deep 板 slide.backgroundColor="#171B26",其余板不动原值。
 */
export function applyBackgroundBoard(slide: LintSlide, board: BackgroundBoard, t: SlideTheme): LintSlide {
	const rest = slide.elements.filter((el) => !isBgFillFamily(el));
	// 插入锚:跳过开头连续的 kb-decor 装饰(wash 等板下的最底层)
	let lead = 0;
	while (lead < rest.length && isKbDecor(rest[lead])) lead++;

	let boardEls: LintElement[];
	if (board.render === "shapes") {
		boardEls = board.buildElements?.(t) ?? [];
	} else {
		const dataUrl = canvasToPng(board, t);
		const img = {
			type: "image",
			x: 0,
			y: 0,
			width: SLIDE_W,
			height: SLIDE_H,
			imageData: dataUrl,
		} as unknown as LintElement;
		boardEls = [img];
	}
	boardEls = markBoardElements(boardEls, board.id);

	const textColor = board.tone === "dark" ? "#FFFFFF" : t.text;
	const elements = [...rest.slice(0, lead), ...boardEls, ...rest.slice(lead)].map((el) =>
		isTextElement(el) ? ({ ...el, textStyle: { ...el.textStyle, color: textColor } } as LintElement) : el,
	);

	const next: LintSlide = { ...slide, elements };
	if (board.id === "deep") next.backgroundColor = "#171B26";
	return next;
}

/** 检测页上当前板子(扫 name=`kb-bg-fill:board:<id>`;未应用/未知 id → null) */
export function boardOfSlide(slide: LintSlide): BackgroundBoard | null {
	for (const el of slide.elements) {
		if (typeof el.name !== "string") continue;
		const m = el.name.match(/^kb-bg-fill:board:(.+)$/);
		if (m) {
			const board = boardById(m[1]);
			if (board) return board;
		}
	}
	return null;
}

/* ── AI 生成链:整组铺板 ─────────────────────────────── */

/** 手动 palette(无预制主题)铺板时的最小主题(缺省与 schemeFromPalette 对齐)。 */
export function paletteSlideTheme(
	palette?: { primary?: string; accent?: string; background?: string; text?: string },
): SlideTheme {
	const primary = palette?.primary ?? "#2F5B94";
	return {
		id: "__palette",
		name: "自定义配色",
		primary,
		accent: palette?.accent ?? primary,
		background: palette?.background ?? "#FFFFFF",
		text: palette?.text ?? "#1F2933",
	};
}

/**
 * 整组铺背景板(kb_create_slides 用):配图页(backgroundImage 已就位)自带
 * 氛围+深色遮罩,不铺板;boardId 未知/未传 → 原样返回零改动。
 *
 * dark 板额外钉一个深 backgroundColor:板子本体是渐变/PNG,pptxLint 的
 * 有效底色计算对两者按透明处理,会拿页面默认浅底判白字对比度 → 误报 →
 * autoFixLint 把已翻白的文字翻回深色(直接毁板)。钉深底色让体检按
 * 白字深底算;板子本体满铺不透明,该值视觉上不可见,只服务体检与降级。
 */
export function applyDeckBackgroundBoard(
	model: LintSlide[],
	boardId: string | undefined,
	theme?: SlideTheme | null,
	palette?: { primary?: string; accent?: string; background?: string; text?: string },
): { board: BackgroundBoard | null; applied: number; skippedImage: number } {
	const board = boardId ? boardById(boardId) : null;
	if (!board) return { board: null, applied: 0, skippedImage: 0 };
	const t = theme ?? paletteSlideTheme(palette);
	let applied = 0;
	let skippedImage = 0;
	model.forEach((slide, i) => {
		if (typeof (slide as { backgroundImage?: string }).backgroundImage === "string") {
			skippedImage += 1;
			return;
		}
		let next = applyBackgroundBoard(slide, board, t);
		// deep 的 #171B26 就是可见底(光斑全透明),applyBackgroundBoard 已钉,不覆盖
		if (board.tone === "dark" && board.id !== "deep") {
			next = { ...next, backgroundColor: mix(t.primary, "#171B26", 0.5) };
		}
		model[i] = next;
		applied += 1;
	});
	return { board, applied, skippedImage };
}

/* ── canvas→PNG 工厂(可注入,测试环境换假实现) ───────── */

/**
 * 把 canvas 板画成 1280×720 PNG dataURL。默认实现走浏览器 canvas;
 * 无 DOM 环境时抛错——node 测试请用 __setCanvasPngFactoryForTest 注入假工厂。
 */
function defaultCanvasToPng(b: BackgroundBoard, t: SlideTheme): string {
	const w = SLIDE_W;
	const h = SLIDE_H;
	let ctx: CanvasRenderingContext2D | null = null;
	let toUrl: () => string;
	if (typeof document !== "undefined" && typeof document.createElement === "function") {
		const cv = document.createElement("canvas");
		cv.width = w;
		cv.height = h;
		ctx = cv.getContext("2d");
		toUrl = () => cv.toDataURL("image/png");
	} else if (typeof OffscreenCanvas !== "undefined") {
		const oc = new OffscreenCanvas(w, h);
		ctx = oc.getContext("2d") as unknown as CanvasRenderingContext2D | null;
		// OffscreenCanvas 无同步 toDataURL(仅异步 convertToBlob)
		toUrl = () => {
			throw new Error("backgroundBoards: OffscreenCanvas 无同步 toDataURL,请注入 __setCanvasPngFactoryForTest");
		};
	} else {
		throw new Error("backgroundBoards: 当前环境无 canvas,请注入 __setCanvasPngFactoryForTest");
	}
	if (!ctx) throw new Error("backgroundBoards: canvas 2d context 不可用");
	b.draw(ctx, w, h, t);
	return toUrl();
}

let canvasToPng: (b: BackgroundBoard, t: SlideTheme) => string = defaultCanvasToPng;

/** 测试注入:替换 canvas→PNG 工厂;传 null 恢复默认实现 */
export function __setCanvasPngFactoryForTest(fn: ((b: BackgroundBoard, t: SlideTheme) => string) | null): void {
	canvasToPng = fn ?? defaultCanvasToPng;
}
