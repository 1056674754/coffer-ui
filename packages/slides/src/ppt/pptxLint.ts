/**
 * Deck 模型确定性体检(P0「给 AI 装眼睛」的一半——不需要视觉模型的那一半)。
 *
 * agent 设计幻灯片时看不见渲染,历史上把深色字排在深色底、元素排出画布都毫无
 * 察觉。本模块对 deck 内存模型做纯几何/色彩计算:对比度、越界、文本重叠、
 * 字号下限、页面密度;并对其中确定性可修的(对比度/越界/字号)给出自动修复。
 *
 * 数据源是内核 deck 模型的结构子集(见 LintSlide),刻意不 import 内核类型,
 * 保证可在 node 单测里纯跑。渐变/图片填充的"有效底色"模型里算不出来,
 * v1 按透明处理(跳过该 shape 的背景贡献)——生成链自产的 deck 不含这类填充。
 */

export interface LintElement {
	id?: string;
	name?: string;
	type?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	text?: string;
	tableData?: {
		columnWidths: number[];
		rows: {
			height: number;
			cells: { text: string; style?: { fontSize?: number } }[];
		}[];
	};
	textStyle?: { fontSize?: number; color?: string; bold?: boolean };
	shapeStyle?: { fillColor?: string; fillMode?: string };
}

export interface LintSlide {
	width?: number;
	height?: number;
	elements: LintElement[];
	backgroundColor?: string;
}

export type LintKind =
	| "contrast"
	| "overflow"
	| "overlap"
	| "min-font"
	| "density"
	| "text-overflow"
	| "occlusion";

export interface LintIssue {
	slideIndex: number;
	elementId?: string;
	kind: LintKind;
	detail: string;
}

/** 内核画布像素(CSS px @96dpi)——与 pptxDeckBuilder 同一口径。 */
export const SLIDE_W = 1280;
export const SLIDE_H = 720;

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const parseHex = (c: string | undefined): [number, number, number] | null => {
	if (!c || !HEX_RE.test(c)) return null;
	let h = c.slice(1);
	if (h.length === 3)
		h = h
			.split("")
			.map((x) => x + x)
			.join("");
	return [
		parseInt(h.slice(0, 2), 16),
		parseInt(h.slice(2, 4), 16),
		parseInt(h.slice(4, 6), 16),
	];
};

const luminance = (rgb: [number, number, number]): number => {
	const [r, g, b] = rgb.map((v) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrastRatio = (a?: string, b?: string): number | null => {
	const ca = parseHex(a);
	const cb = parseHex(b);
	if (!ca || !cb) return null;
	const la = luminance(ca);
	const lb = luminance(cb);
	const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
	return (hi + 0.05) / (lo + 0.05);
};

const isSolidFill = (el: LintElement): string | null => {
	const style = el.shapeStyle;
	if (!style) return null;
	if (style.fillMode && style.fillMode !== "solid") return null;
	return style.fillColor && HEX_RE.test(style.fillColor)
		? style.fillColor
		: null;
};

const bbox = (
	el: LintElement,
): { x: number; y: number; w: number; h: number } | null => {
	if (
		typeof el.x !== "number" ||
		typeof el.y !== "number" ||
		typeof el.width !== "number" ||
		typeof el.height !== "number"
	) {
		return null;
	}
	return { x: el.x, y: el.y, w: el.width, h: el.height };
};

const containsCenter = (
	outer: { x: number; y: number; w: number; h: number },
	inner: { x: number; y: number; w: number; h: number },
): boolean => {
	const cx = inner.x + inner.w / 2;
	const cy = inner.y + inner.h / 2;
	return (
		cx >= outer.x &&
		cx <= outer.x + outer.w &&
		cy >= outer.y &&
		cy <= outer.y + outer.h
	);
};

/** 文本元素的有效底色:z 序下最后一个罩住文本中心的实心色块,兜底页面背景色。 */
const effectiveBackground = (
	slide: LintSlide,
	el: LintElement,
	box: { x: number; y: number; w: number; h: number },
): string => {
	let bg =
		slide.backgroundColor && HEX_RE.test(slide.backgroundColor)
			? slide.backgroundColor
			: "#FFFFFF";
	for (const candidate of slide.elements) {
		if (candidate === el) break;
		const fill = isSolidFill(candidate);
		if (!fill) continue;
		const cbox = bbox(candidate);
		if (cbox && containsCenter(cbox, box)) bg = fill;
	}
	return bg;
};

const textElements = (slide: LintSlide): LintElement[] =>
	slide.elements.filter(
		(el) => typeof el.text === "string" && el.text.trim().length > 0,
	);

export function lintDeckModel(slides: LintSlide[]): LintIssue[] {
	const issues: LintIssue[] = [];
	slides.forEach((slide, slideIndex) => {
		const canvasW = slide.width ?? SLIDE_W,
			canvasH = slide.height ?? SLIDE_H;
		const texts = textElements(slide);
		for (const el of slide.elements) {
			const b = bbox(el);
			if (
				b &&
				el.type !== "text" &&
				(b.x < -2 ||
					b.y < -2 ||
					b.x + b.w > canvasW + 2 ||
					b.y + b.h > canvasH + 2)
			)
				issues.push({
					slideIndex,
					elementId: el.id,
					kind: "overflow",
					detail: "对象超出画布边界",
				});
			if (el.tableData && b) {
				const total = el.tableData.columnWidths.reduce((a, n) => a + n, 0);
				for (const row of el.tableData.rows)
					row.cells.forEach((cell, col) => {
						const fs = ((cell.style?.fontSize ?? 24) * 4) / 3,
							width = b.w * (el.tableData!.columnWidths[col] / total) - 16;
						const lines = cell.text
							.split(/\r\n|[\r\n\u2028\u2029]/)
							.reduce((sum, line) => {
								const units = Array.from(line).reduce(
									(n, ch) => n + (/[^\u0000-\u00ff]/.test(ch) ? 1 : 0.55),
									0,
								);
								return (
									sum + Math.max(1, Math.ceil(units / Math.max(1, width / fs)))
								);
							}, 0);
						if (lines * fs * 1.2 > row.height + 4)
							issues.push({
								slideIndex,
								elementId: el.id,
								kind: "text-overflow",
								detail: "原生表格单元格文字超出行高，请减少文字或行列数量",
							});
					});
			}
		}
		for (const el of texts) {
			const b = bbox(el);
			if (!b) continue;
			const later = slide.elements.slice(slide.elements.indexOf(el) + 1);
			if (
				later.some((top) => {
					if (top.type !== "image" && !isSolidFill(top)) return false;
					const a = bbox(top);
					if (!a) return false;
					return (
						Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
							Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)) >
						b.w * b.h * 0.2
					);
				})
			)
				issues.push({
					slideIndex,
					elementId: el.id,
					kind: "occlusion",
					detail: "后层图片或不透明形状遮挡正文",
				});
		}

		// 空页/密度:几乎没有任何文本面积(标题页等单元素版式也该有标题)
		const textArea = texts.reduce((sum, el) => {
			const b = bbox(el);
			return sum + (b ? Math.max(0, b.w) * Math.max(0, b.h) : 0);
		}, 0);
		if (texts.length === 0) {
			issues.push({
				slideIndex,
				kind: "density",
				detail: "页面没有任何文字内容",
			});
		} else if (textArea / (canvasW * canvasH) < 0.04) {
			issues.push({
				slideIndex,
				kind: "density",
				detail: "文字占页面比例过低(<4%),内容显得空洞",
			});
		}

		texts.forEach((el) => {
			const box = bbox(el);
			if (!box) return;

			// 越界
			if (
				box.x < -2 ||
				box.y < -2 ||
				box.x + box.w > canvasW + 2 ||
				box.y + box.h > canvasH + 2
			) {
				issues.push({
					slideIndex,
					elementId: el.id,
					kind: "overflow",
					detail: "元素超出画布边界",
				});
			}

			// 对比度(自身形状填充优先,否则按层叠找有效底色)
			const ownFill = isSolidFill(el);
			const bg = ownFill ?? effectiveBackground(slide, el, box);
			const color = el.textStyle?.color ?? "#000000";
			const fontSize = el.textStyle?.fontSize;
			const large =
				typeof fontSize === "number" &&
				(fontSize >= 24 || (fontSize >= 18 && el.textStyle?.bold === true));
			const ratio = contrastRatio(color, bg);
			if (ratio !== null && ratio < (large ? 3 : 4.5)) {
				issues.push({
					slideIndex,
					elementId: el.id,
					kind: "contrast",
					detail: `文字颜色 ${color} 在背景 ${bg} 上对比度 ${ratio.toFixed(1)}:1,低于 ${large ? 3 : 4.5}:1`,
				});
			}

			// Count CJK/full-width glyphs at one em; Latin at 0.55 em. Deliberately
			// conservative: flag for redesign, never silently shrink user content.
			if (typeof fontSize === "number" && fontSize > 0) {
				const capacity = Math.max(1, (box.w - 16) / fontSize);
				const lines = (el.text ?? "")
					.split("\n")
					.reduce(
						(sum, line) =>
							sum +
							Math.max(
								1,
								Math.ceil(
									Array.from(line).reduce(
										(n, ch) => n + (/[^\u0000-\u00ff]/.test(ch) ? 1 : 0.55),
										0,
									) / capacity,
								),
							),
						0,
					);
				if (lines * fontSize * 1.2 > box.h + 4)
					issues.push({
						slideIndex,
						elementId: el.id,
						kind: "text-overflow",
						detail:
							"按中文/西文实际字号估算文字超出文本框，请精简或调整版式，禁止缩小掩盖",
					});
			}

			// 字号下限
			if (typeof fontSize === "number" && fontSize < 12) {
				issues.push({
					slideIndex,
					elementId: el.id,
					kind: "min-font",
					detail: `字号 ${(fontSize * 0.75).toFixed(1)}pt 过小(内核单位px，下限9pt)`,
				});
			}
		});

		// 文本-文本重叠(面积交叠超过较小者的 18%)
		for (let i = 0; i < texts.length; i++) {
			for (let j = i + 1; j < texts.length; j++) {
				const a = bbox(texts[i]);
				const b = bbox(texts[j]);
				if (!a || !b) continue;
				const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
				const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
				if (ox <= 0 || oy <= 0) continue;
				const inter = ox * oy;
				const minArea = Math.min(a.w * a.h, b.w * b.h);
				if (minArea > 0 && inter / minArea > 0.18) {
					issues.push({
						slideIndex,
						elementId: texts[j].id,
						kind: "overlap",
						detail: `两个文本元素重叠(交叠占较小者 ${Math.round((inter / minArea) * 100)}%)`,
					});
				}
			}
		}
	});
	return issues;
}

export interface AutoFixResult {
	fixed: string[];
	remaining: LintIssue[];
}

/**
 * 确定性自修:对比度翻白/翻黑、越界钳制、字号抬到下限。直接改传入模型
 * (调用方应当持有 compose 新建的模型,不要对编辑器活模型调用——编辑器侧
 * 的修改必须走 batchUpdateElements 保撤销栈)。
 */
export function autoFixLint(slides: LintSlide[]): AutoFixResult {
	const fixed: string[] = [];
	slides.forEach((slide, slideIndex) => {
		const canvasW = slide.width ?? SLIDE_W,
			canvasH = slide.height ?? SLIDE_H;
		textElements(slide).forEach((el) => {
			const box = bbox(el);
			if (!box) return;

			let boxNow = box;
			if (
				box.x < 0 ||
				box.y < 0 ||
				box.x + box.w > canvasW ||
				box.y + box.h > canvasH
			) {
				const nx = Math.min(
					Math.max(0, box.x),
					canvasW - Math.min(box.w, canvasW),
				);
				const ny = Math.min(
					Math.max(0, box.y),
					canvasH - Math.min(box.h, canvasH),
				);
				const nw = Math.min(box.w, canvasW);
				const nh = Math.min(box.h, canvasH);
				el.x = nx;
				el.y = ny;
				el.width = nw;
				el.height = nh;
				boxNow = { x: nx, y: ny, w: nw, h: nh };
				fixed.push(`第${slideIndex + 1}页元素越界,已钳制回画布内`);
			}

			const ownFill = isSolidFill(el);
			const bg = ownFill ?? effectiveBackground(slide, el, boxNow);
			const color = el.textStyle?.color ?? "#000000";
			const fontSize = el.textStyle?.fontSize;
			const large =
				typeof fontSize === "number" &&
				(fontSize >= 24 || (fontSize >= 18 && el.textStyle?.bold === true));
			const ratio = contrastRatio(color, bg);
			if (ratio !== null && ratio < (large ? 3 : 4.5)) {
				const next =
					luminance(parseHex(bg) ?? [255, 255, 255]) < 0.35
						? "#FFFFFF"
						: "#111111";
				if (next !== color) {
					el.textStyle = { ...el.textStyle, color: next };
					fixed.push(
						`第${slideIndex + 1}页「${el.text?.slice(0, 12)}…」文字颜色改为 ${next}(原 ${color} 对比度不足)`,
					);
				}
			}

			if (typeof fontSize === "number" && fontSize < 12) {
				el.textStyle = { ...el.textStyle, fontSize: 12 };
				fixed.push(`第${slideIndex + 1}页字号 ${fontSize} 抬到 12`);
			}
		});
	});
	const remaining = lintDeckModel(slides);
	return { fixed, remaining };
}
