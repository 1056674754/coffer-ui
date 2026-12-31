/** 「92% 家长满意度」→ 值 92% + 说明「家长满意度」。 */
export function splitMetricLine(line: string): { value: string; caption: string } {
  const tokens = line.split(/\s+/).filter(Boolean);
  const idx = tokens.findIndex((t) => /\d/.test(t));
  if (idx === -1) return { value: "", caption: line };
  let value = tokens[idx] ?? "";
  const UNIT_RE = /^[℃°%‰xX×+]+/;
  for (let j = idx + 1; j < tokens.length && value.length < 12; j++) {
    const tok = tokens[j] ?? "";
    const unit = tok.match(UNIT_RE)?.[0];
    if (!unit) break;
    value += unit;
    tokens[j] = tok.slice(unit.length);
  }
  const caption = idx === 0 ? tokens.slice(1).filter(Boolean).join(" ") : line;
  return { value, caption };
}
