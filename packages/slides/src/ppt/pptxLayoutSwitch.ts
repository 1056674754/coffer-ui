/**
 * 版式切换引擎——「有内容的页也能切版式」(对齐飞书幻灯片行为)。
 *
 * 已有内容的页(PptxSlide,elements 绝对定位)换版式分四步:
 *  1. extractSlideFields:按内核模板元素 name 抽字段。name 是内核写死的稳定契约
 *     (2026-09-20 从 node_modules/pptx-react-viewer/dist/chunk-2G3UN26C.mjs 的
 *     buildXxxSlide 逐一核实,勿凭记忆猜):
 *       文本字段 = Title / Subtitle / Content / Left|Right Content /
 *         Left|Right Header / Left|Right Body / Quote / Attribution /
 *         Section Title / Section Caption / Closing Title / Contact /
 *         Agenda Item N / Milestone Label N / Milestone Caption N /
 *         Metric Value N / Metric Caption N
 *       脚手架(随模板重生,不搬运)= Title Rule / Accent Bar / Quote Mark /
 *         Timeline Rule / Section Panel / Section Number / Agenda Number N /
 *         Agenda Divider N / Milestone Marker N / Metric Tile N
 *  2. buildSlideTemplateSlide 按目标版式造全新模板页(主题 scheme 随行)。
 *  3. 把字段灌回新页对应 name 的槽位(与 pptxDeckCompose 同一套回填语义,
 *     指标行复用其 splitMetricLine;此处按 name 定位而非 {{role}} 标记,因为
 *     抽取/回填两端都拿 name 当键,一份数据两用更直接)。目标版式没有对应
 *     槽位的列表类内容(指标/目录/时间轴)在有正文槽(Content)时降级并入
 *     要点;标量类(副标题/左右栏等)不降级。
 *  4. 旧页里没被吸收的内容元素原样追加到新页末尾(同一对象、位置不动,允许
 *     与模板重叠——飞书同款「怪但不丢」);抽不到内容的槽位保留模板占位文字。
 *
 * 幂等:旧页的主题装饰(kb-decor 标记)不搬运,新装饰按目标版式重铺,反复
 * 切换不翻倍(pptxThemes.applyThemeDecorationsIdempotent)。入参 slide 不被
 * mutate,返回全新 slide 对象;name 写入 kb-layout:<target> 版式标记。
 */
import { buildSlideTemplateSlide, SLIDE_TEMPLATES, type SlideTemplateId } from "pptx-react-viewer";

import { splitMetricLine } from "./splitMetricLine";
import { SLIDE_H, SLIDE_W, type LintElement, type LintSlide } from "./pptxLint";
import {
	applyThemeDecorationsIdempotent,
	stripThemeDecorations,
	THEME_LAYOUT_NAME_PREFIX,
	themeScheme,
	type SlideTheme,
} from "./pptxThemes";

export interface ExtractedSlideFields {
	/** 页面主标题(Title 元素) */
	title?: string;
	/** 副标题(title 版式 Subtitle 元素) */
	subtitle?: string;
	/** 正文要点(Content 元素按\n 拆、去 • 前缀;内核模板一行一条,用户手改超行也全量保留) */
	points?: string[];
	/** 左栏正文(twoContent「Left Content」/ comparison「Left Body」) */
	leftContent?: string;
	/** 右栏正文(twoContent「Right Content」/ comparison「Right Body」) */
	rightContent?: string;
	/** 对比左列列头(comparison「Left Header」) */
	optionA?: string;
	/** 对比右列列头(comparison「Right Header」) */
	optionB?: string;
	/** 目录行(Agenda Item N,每行一条) */
	agendaItems?: string[];
	/** 引言正文(Quote) */
	quoteText?: string;
	/** 引言署名(Attribution) */
	quoteAttribution?: string;
	/** 时间轴步骤(Milestone Label N) */
	timelineSteps?: string[];
	/** 时间轴说明(Milestone Caption N) */
	timelineCaptions?: string[];
	/** 指标行(Metric Value N + Metric Caption N,拼成「数值 说明」) */
	metrics?: string[];
	/** 章节标题(Section Title) */
	sectionTitle?: string;
	/** 章节说明(Section Caption) */
	sectionCaption?: string;
	/** 结束页大字(Closing Title) */
	thankYou?: string;
	/** 结束页联系行(Contact) */
	contactLine?: string;
}

type ScalarFieldKey =
	| "title"
	| "subtitle"
	| "leftContent"
	| "rightContent"
	| "optionA"
	| "optionB"
	| "quoteText"
	| "quoteAttribution"
	| "sectionTitle"
	| "sectionCaption"
	| "thankYou"
	| "contactLine";

type ListFieldKey = "agendaItems" | "timelineSteps" | "timelineCaptions" | "metrics";

const SCALAR_KEYS: readonly ScalarFieldKey[] = [
	"title",
	"subtitle",
	"leftContent",
	"rightContent",
	"optionA",
	"optionB",
	"quoteText",
	"quoteAttribution",
	"sectionTitle",
	"sectionCaption",
	"thankYou",
	"contactLine",
];

const LIST_KEYS: readonly ListFieldKey[] = ["agendaItems", "timelineSteps", "timelineCaptions", "metrics"];

/** 文本字段名(内容会被抽取/回填的槽位)。 */
const FIELD_NAME_EXACT = new Set([
	"Title",
	"Subtitle",
	"Content",
	"Left Content",
	"Right Content",
	"Left Header",
	"Right Header",
	"Left Body",
	"Right Body",
	"Quote",
	"Attribution",
	"Section Title",
	"Section Caption",
	"Closing Title",
	"Contact",
]);
const FIELD_NAME_NUMBERED_RE = /^(?:Agenda Item|Milestone Label|Milestone Caption|Metric Value|Metric Caption) \d+$/;
/** 脚手架名(模板自带的形状/硬编码序号,切版式时随新模板重生,不搬运)。 */
const SCAFFOLD_NAME_RE =
	/^(?:Title Rule|Accent Bar|Quote Mark|Timeline Rule|Section Panel|Section Number|Agenda Number \d+|Agenda Divider \d+|Milestone Marker \d+|Metric Tile \d+)$/;

type NameKind = "field" | "scaffold" | null;

function classifyName(el: LintElement): NameKind {
	const name = typeof el.name === "string" ? el.name : "";
	if (!name) return null;
	if (FIELD_NAME_EXACT.has(name)) return "field";
	if (FIELD_NAME_NUMBERED_RE.test(name)) return "field";
	if (SCAFFOLD_NAME_RE.test(name)) return "scaffold";
	return null;
}

const elName = (el: LintElement): string => (typeof el.name === "string" ? el.name : "");
const hasText = (el: LintElement): boolean => typeof el.text === "string" && el.text.trim().length > 0;

/** 内核 Content 文本 → 要点行(去「• 」前缀、去空行)。 */
const splitPoints = (text: string): string[] =>
	text
		.split("\n")
		.map((line) => line.replace(/^[•·]\s*/, "").trim())
		.filter(Boolean);

interface ScalarPiece {
	text: string;
	source: LintElement;
}

interface ListPiece {
	text: string;
	sources: LintElement[];
}

interface ExtractedInternals {
	scalars: Partial<Record<ScalarFieldKey, ScalarPiece>>;
	points?: { lines: string[]; source: LintElement };
	lists: Record<ListFieldKey, ListPiece[]>;
}

const emptyInternals = (): ExtractedInternals => ({
	scalars: {},
	lists: { agendaItems: [], timelineSteps: [], timelineCaptions: [], metrics: [] },
});

/** 带序号槽位按 index 归位,稀疏序号(缺中间行)用空占位补齐对齐。 */
function placeNumbered(list: ListPiece[], index1: number, piece: ListPiece): void {
	while (list.length < index1 - 1) list.push({ text: "", sources: [] });
	if (list.length >= index1) {
		if (!list[index1 - 1].text) list[index1 - 1] = piece;
		return;
	}
	list.push(piece);
}

function extractInternals(slide: LintSlide): ExtractedInternals {
	const ext = emptyInternals();
	const setScalar = (key: ScalarFieldKey, text: string, source: LintElement) => {
		const trimmed = text.trim();
		if (!trimmed || ext.scalars[key]) return;
		ext.scalars[key] = { text: trimmed, source };
	};
	const metricValues = new Map<number, ScalarPiece>();
	const metricCaptions = new Map<number, ScalarPiece>();

	for (const el of slide.elements) {
		const name = elName(el);
		if (!name) continue;
		const text = typeof el.text === "string" ? el.text : "";

		if (name === "Title") {
			setScalar("title", text, el);
		} else if (name === "Subtitle") {
			setScalar("subtitle", text, el);
		} else if (name === "Content") {
			if (!ext.points) {
				const lines = splitPoints(text);
				if (lines.length) ext.points = { lines, source: el };
			}
		} else if (name === "Left Content" || name === "Left Body") {
			setScalar("leftContent", text, el);
		} else if (name === "Right Content" || name === "Right Body") {
			setScalar("rightContent", text, el);
		} else if (name === "Left Header") {
			setScalar("optionA", text, el);
		} else if (name === "Right Header") {
			setScalar("optionB", text, el);
		} else if (name === "Quote") {
			setScalar("quoteText", text, el);
		} else if (name === "Attribution") {
			setScalar("quoteAttribution", text, el);
		} else if (name === "Section Title") {
			setScalar("sectionTitle", text, el);
		} else if (name === "Section Caption") {
			setScalar("sectionCaption", text, el);
		} else if (name === "Closing Title") {
			setScalar("thankYou", text, el);
		} else if (name === "Contact") {
			setScalar("contactLine", text, el);
		} else {
			const agenda = name.match(/^Agenda Item (\d+)$/);
			if (agenda) {
				placeNumbered(ext.lists.agendaItems, Number(agenda[1]), { text: text.trim(), sources: [el] });
				continue;
			}
			const step = name.match(/^Milestone Label (\d+)$/);
			if (step) {
				placeNumbered(ext.lists.timelineSteps, Number(step[1]), { text: text.trim(), sources: [el] });
				continue;
			}
			const caption = name.match(/^Milestone Caption (\d+)$/);
			if (caption) {
				placeNumbered(ext.lists.timelineCaptions, Number(caption[1]), { text: text.trim(), sources: [el] });
				continue;
			}
			const value = name.match(/^Metric Value (\d+)$/);
			if (value) {
				if (!metricValues.has(Number(value[1]))) metricValues.set(Number(value[1]), { text: text.trim(), source: el });
				continue;
			}
			const metricCaption = name.match(/^Metric Caption (\d+)$/);
			if (metricCaption) {
				if (!metricCaptions.has(Number(metricCaption[1])))
					metricCaptions.set(Number(metricCaption[1]), { text: text.trim(), source: el });
				continue;
			}
		}
	}

	const metricIndexes = [...new Set([...metricValues.keys(), ...metricCaptions.keys()])].sort((a, b) => a - b);
	for (const i of metricIndexes) {
		const value = metricValues.get(i);
		const caption = metricCaptions.get(i);
		const joined = [value?.text, caption?.text]
			.map((part) => part ?? "")
			.filter(Boolean)
			.join(" ");
		if (!joined) continue;
		ext.lists.metrics.push({ text: joined, sources: [value?.source, caption?.source].filter((s): s is LintElement => Boolean(s)) });
	}
	return ext;
}

/** 按内核模板元素 name 把页上内容抽成字段(只读,不改页)。 */
export function extractSlideFields(slide: LintSlide): ExtractedSlideFields {
	const ext = extractInternals(slide);
	const out: ExtractedSlideFields = {};
	for (const key of SCALAR_KEYS) {
		const text = ext.scalars[key]?.text;
		if (text) (out as Record<string, unknown>)[key] = text;
	}
	if (ext.points?.lines.length) out.points = ext.points.lines;
	for (const key of LIST_KEYS) {
		const items = ext.lists[key].map((piece) => piece.text).filter(Boolean);
		if (items.length) out[key] = items;
	}
	return out;
}

/** 各版式的标量槽位:[字段, 新页槽位元素 name](内核 buildXxxSlide 的固定 name)。 */
const SCALAR_SLOTS: Record<SlideTemplateId, ReadonlyArray<readonly [ScalarFieldKey, string]>> = {
	title: [
		["title", "Title"],
		["subtitle", "Subtitle"],
	],
	titleAndContent: [["title", "Title"]],
	sectionHeader: [
		["sectionTitle", "Section Title"],
		["sectionCaption", "Section Caption"],
	],
	agenda: [["title", "Title"]],
	twoContent: [
		["title", "Title"],
		["leftContent", "Left Content"],
		["rightContent", "Right Content"],
	],
	comparison: [
		["title", "Title"],
		["optionA", "Left Header"],
		["optionB", "Right Header"],
		["leftContent", "Left Body"],
		["rightContent", "Right Body"],
	],
	quote: [
		["quoteText", "Quote"],
		["quoteAttribution", "Attribution"],
	],
	timeline: [["title", "Title"]],
	keyMetrics: [["title", "Title"]],
	titleOnly: [["title", "Title"]],
	closing: [
		["thankYou", "Closing Title"],
		["contactLine", "Contact"],
	],
	blank: [],
};

const LAYOUT_IDS: ReadonlySet<string> = new Set(SLIDE_TEMPLATES.map((s) => s.id));

let idSeq = 0;

/**
 * 把已有内容的页切到目标版式,返回全新 slide(入参不 mutate)。
 * 未被吸收的旧内容元素原样追加在新页末尾;未命中的槽位保留模板占位文字。
 */
export function switchSlideLayout(slide: LintSlide, targetLayout: string, theme: SlideTheme): LintSlide {
	if (!LAYOUT_IDS.has(targetLayout)) throw new Error(`switchSlideLayout: 未知版式「${targetLayout}」`);
	const ext = extractInternals(slide);
	const built = buildSlideTemplateSlide(targetLayout as SlideTemplateId, `kb-layout-el-${(idSeq++).toString(36)}`, 1, {
		slideWidth: SLIDE_W,
		slideHeight: SLIDE_H,
		scheme: themeScheme(theme),
		idFor: (index) => `kb-layout-el-${(idSeq++).toString(36)}-${index}`,
	}) as unknown as LintSlide;

	const consumed = new Set<LintElement>();
	const slotByName = new Map<string, LintElement>();
	for (const el of built.elements) {
		const name = elName(el);
		if (name && !slotByName.has(name)) slotByName.set(name, el);
	}

	// 1. 标量槽位。Title 带 sectionTitle/thankYou 兜底(都是「页面主标题」角色),
	//    让节标题页/结束页切去常规版式时标题不落空。
	for (const [field, slotName] of SCALAR_SLOTS[targetLayout as SlideTemplateId]) {
		const slotEl = slotByName.get(slotName);
		if (!slotEl) continue;
		const piece =
			field === "title" ? (ext.scalars.title ?? ext.scalars.sectionTitle ?? ext.scalars.thankYou) : ext.scalars[field];
		if (!piece?.text) continue;
		slotEl.text = piece.text;
		consumed.add(piece.source);
	}

	// 2. 列表槽位(目录行/时间轴步骤与说明),记录该字段是否在目标版式找到家。
	const listHomes = new Set<ListFieldKey>();
	const fillNumbered = (key: ListFieldKey, slotName: (index1: number) => string) => {
		let home = false;
		ext.lists[key].forEach((piece, i) => {
			const slotEl = slotByName.get(slotName(i + 1));
			if (!slotEl || !piece.text) return;
			slotEl.text = piece.text;
			piece.sources.forEach((s) => consumed.add(s));
			home = true;
		});
		if (home) listHomes.add(key);
	};
	fillNumbered("agendaItems", (i) => `Agenda Item ${i}`);
	fillNumbered("timelineSteps", (i) => `Milestone Label ${i}`);
	fillNumbered("timelineCaptions", (i) => `Milestone Caption ${i}`);

	// 3. 指标槽位(Metric Value/Caption 成对;「数值 说明」复用 compose 的 splitMetricLine)。
	{
		let home = false;
		ext.lists.metrics.forEach((piece, i) => {
			const valueEl = slotByName.get(`Metric Value ${i + 1}`);
			if (!valueEl || !piece.text) return;
			const parsed = splitMetricLine(piece.text);
			valueEl.text = parsed.value || "—";
			if (piece.sources[0]) consumed.add(piece.sources[0]);
			const captionEl = slotByName.get(`Metric Caption ${i + 1}`);
			if (parsed.value && captionEl) {
				captionEl.text = parsed.caption || parsed.value;
				if (piece.sources[1]) consumed.add(piece.sources[1]);
			}
			home = true;
		});
		if (home) listHomes.add("metrics");
	}

	// 4. 正文槽:要点回填;没家的列表字段(指标/目录/时间轴)降级并入要点,
	//    与 compose 同款「• 」bullet 形态。
	const contentEl = slotByName.get("Content");
	if (contentEl) {
		const lines = [...(ext.points?.lines ?? [])];
		if (ext.points) consumed.add(ext.points.source);
		for (const key of LIST_KEYS) {
			if (listHomes.has(key)) continue;
			for (const piece of ext.lists[key]) {
				if (!piece.text) continue;
				lines.push(piece.text);
				piece.sources.forEach((s) => consumed.add(s));
			}
		}
		if (lines.length) contentEl.text = lines.map((line) => `• ${line}`).join("\n");
	}

	// 5. 旧内容兜底:非装饰、未被吸收的元素原样搬运(同一对象,位置不动):
	//    用户手绘/图片一律保留;模板字段元素只剩「有文字但目标版式装不下」的,
	//    占位空壳与脚手架(Title Rule/Metric Tile/Agenda Number 等)随新模板重生,不搬。
	const leftovers = stripThemeDecorations({ elements: slide.elements }).filter((el) => {
		if (consumed.has(el)) return false;
		const kind = classifyName(el);
		if (kind === "scaffold") return false;
		if (kind === "field") return hasText(el);
		return true;
	});

	// 6. 收尾:背景沿用旧页(旧页没有才用模板底色),写版式标记,按目标版式重铺
	//    装饰(幂等:旧装饰不搬运,反复切换不翻倍)。
	//    背景填充形状(kb-bg-fill,不透明渐变)必须永远垫底——若混进末尾追加的
	//    leftovers 会盖住整个版式内容(生产实测:封面切时间线后整页只剩渐变)。
	const isBgFill = (el: LintElement) =>
		el.id === "kb-bg-fill" || (el as { name?: string }).name === "kb-bg-fill";
	const bgFills = leftovers.filter(isBgFill);
	const carryOver = leftovers.filter((el) => !isBgFill(el));
	built.backgroundColor = slide.backgroundColor ?? built.backgroundColor;
	(built as { name?: string }).name = `${THEME_LAYOUT_NAME_PREFIX}${targetLayout}`;
	applyThemeDecorationsIdempotent(built, targetLayout, theme);
	built.elements = [...bgFills, ...built.elements, ...carryOver];
	return built;
}
