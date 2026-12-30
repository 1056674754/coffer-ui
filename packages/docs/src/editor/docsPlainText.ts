/**
 * 文档正文纯文本序列化(digest 上行用)。
 *
 * 取舍:复用 DocsHeaderActions 下载 Markdown 的 DOM textContent 方案 ——
 * 直接读已渲染的编辑器 DOM(`[aria-label="文档正文"]` 的块级子元素),
 * 与用户所见完全一致,且不依赖 Plate editor API 的装配时机(编辑器实例
 * 在组件闭包内,页面层拿不到)。代价:丢失列表嵌套/行内样式/任务勾选态等
 * 结构信息(标题/引用以 Markdown 记号保留,便于 AI 阅读)。
 * digest 语义是「给 AI 读的正文摘要」,该保真度 P1 足够;结构化序列化留 P2。
 */
type DocsValue = Array<{
  type: "blockquote" | "h1" | "h2" | "h3" | "p";
  listStyleType?: "decimal" | "disc";
  listStart?: number;
  indent?: number;
  children: Array<{ text: string }>;
}>;

function emptyValue(): DocsValue {
  return [{ type: "p", children: [{ text: "" }] }];
}

export function serializeDocsPlainText(): string {
  if (typeof document === "undefined") return "";
  const editor = document.querySelector('[aria-label="文档正文"]');
  if (!(editor instanceof HTMLElement)) return "";
  const lines = Array.from(editor.children).flatMap((block) => {
    const text = block.textContent?.trim() ?? "";
    if (!text) return [];
    const listBlock = block.querySelector<HTMLElement>(".docs-list-block");
    if (listBlock) {
      const content = listBlock.querySelector<HTMLElement>(".docs-list-block__content")?.textContent?.trim() ?? text;
      if (listBlock.classList.contains("docs-list-block--decimal")) {
        const marker = listBlock.querySelector<HTMLElement>(".docs-list-block__marker")?.textContent?.trim() || "1.";
        return [`${marker} ${content}`];
      }
      if (listBlock.classList.contains("docs-list-block--disc")) return [`- ${content}`];
    }
    if (block.tagName === "H1") return [`# ${text}`];
    if (block.tagName === "H2") return [`## ${text}`];
    if (block.tagName === "H3") return [`### ${text}`];
    if (block.tagName === "BLOCKQUOTE") return [`> ${text}`];
    return [text];
  });
  return lines.join("\n\n");
}

export function parseDocsPlainText(input: string): DocsValue {
  const source = input.trim();
  if (!source) return emptyValue();

  const blocks: DocsValue = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({ type: "p", children: [{ text: paragraphLines.join(" ") }] });
    paragraphLines = [];
  };

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      continue;
    }
    if (line.startsWith("### ")) {
      flushParagraph();
      blocks.push({ type: "h3", children: [{ text: line.slice(4).trim() }] });
      continue;
    }
    if (line.startsWith("## ")) {
      flushParagraph();
      blocks.push({ type: "h2", children: [{ text: line.slice(3).trim() }] });
      continue;
    }
    if (line.startsWith("# ")) {
      flushParagraph();
      blocks.push({ type: "h1", children: [{ text: line.slice(2).trim() }] });
      continue;
    }
    if (line.startsWith("> ")) {
      flushParagraph();
      blocks.push({ type: "blockquote", children: [{ text: line.slice(2).trim() }] });
      continue;
    }
    const unorderedItem = /^[-*+]\s+(.+)$/.exec(line);
    if (unorderedItem) {
      flushParagraph();
      blocks.push({
        type: "p",
        listStyleType: "disc",
        indent: 1,
        children: [{ text: (unorderedItem[1] ?? "").trim() }],
      });
      continue;
    }
    const orderedItem = /^(\d+)\.\s+(.+)$/.exec(line);
    if (orderedItem) {
      flushParagraph();
      blocks.push({
        type: "p",
        listStyleType: "decimal",
        listStart: Number(orderedItem[1] ?? 1),
        indent: 1,
        children: [{ text: (orderedItem[2] ?? "").trim() }],
      });
      continue;
    }
    paragraphLines.push(line);
  }

  flushParagraph();
  return blocks.length > 0 ? blocks : emptyValue();
}
