import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import * as XLSX from "@e965/xlsx";

import {
  parseSqref,
  parseXlsxConditionalFormatting,
  parseXlsxDxfs,
  SHEET_CONDITIONAL_FORMATTING_PLUGIN,
} from "../dist/xlsxConditionalFormatting.js";
import { parseXlsxExtras } from "../dist/xlsxFidelity.js";
import { snapshotToXlsxBytes, workbookToSnapshot } from "../dist/workbookSnapshot.js";

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

const DXF_BLOCK = `<dxfs count="7">
<dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>
<dxf><font><color rgb="FF9C5700"/></font><fill><patternFill><bgColor rgb="FFFFE699"/></patternFill></fill></dxf>
<dxf><font><color rgb="FF006100"/></font><fill><patternFill><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf>
<dxf><font><b/><color rgb="FF1F4E78"/></font><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor rgb="FFFFFFFF"/></patternFill></fill></dxf>
<dxf><numFmt numFmtId="164" formatCode="0.0%"/></dxf>
<dxf><font><i/><color theme="4"/></font></dxf>
<dxf><font><b/></font><fill><patternFill patternType="solid"><fgColor rgb="00E2EFDA"/></patternFill></fill></dxf>
</dxfs>`;

const SHEET_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">
<dimension ref="A1:H6"/>
<sheetViews><sheetView workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="14.25"/>
<cols><col min="1" max="8" width="14" customWidth="1"/></cols>
<sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>部门</t></is></c><c r="B1" t="inlineStr"><is><t>工时</t></is></c><c r="C1" t="inlineStr"><is><t>状态</t></is></c><c r="D1" t="inlineStr"><is><t>预算使用率</t></is></c><c r="E1" t="inlineStr"><is><t>环比</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>研发部</t></is></c><c r="B2"><v>1200</v></c><c r="C2" t="inlineStr"><is><t>超支预警</t></is></c><c r="D2"><v>0.92</v></c><c r="E2"><v>15</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>设计部</t></is></c><c r="B3"><v>860</v></c><c r="C3" t="inlineStr"><is><t>关注</t></is></c><c r="D3"><v>0.72</v></c><c r="E3"><v>5</v></c></row>
<row r="4"><c r="A4" t="inlineStr"><is><t>运营部</t></is></c><c r="B4"><v>640</v></c><c r="C4" t="inlineStr"><is><t>正常</t></is></c><c r="D4"><v>0.55</v></c><c r="E4"><v>-4</v></c></row>
<row r="5"><c r="A5" t="inlineStr"><is><t>市场部</t></is></c><c r="B5"><v>930</v></c><c r="C5" t="inlineStr"><is><t>正常</t></is></c><c r="D5"><v>0.64</v></c><c r="E5"><v>2</v></c></row>
<row r="6"><c r="A6" t="inlineStr"><is><t>财务部</t></is></c><c r="B6"><v>410</v></c><c r="C6" t="inlineStr"><is><t>关注</t></is></c><c r="D6"><v>0.48</v></c><c r="E6"><v>-8</v></c></row>
</sheetData>
<conditionalFormatting sqref="D2:D6"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>0.8</formula></cfRule><cfRule type="cellIs" dxfId="1" priority="2" operator="between"><formula>0.6</formula><formula>0.8</formula></cfRule><cfRule type="cellIs" dxfId="2" priority="3" operator="lessThanOrEqual"><formula>0.6</formula></cfRule></conditionalFormatting>
<conditionalFormatting sqref="B2:B6"><cfRule type="colorScale" priority="4"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale></cfRule><cfRule type="iconSet" priority="5"><iconSet iconSet="3Arrows" showValue="1"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet></cfRule></conditionalFormatting>
<conditionalFormatting sqref="C2:C6"><cfRule type="containsText" dxfId="4" priority="6" operator="containsText" text="关注"><formula>NOT(ISERROR(SEARCH("关注",C2)))</formula></cfRule><cfRule type="containsText" dxfId="3" priority="7" operator="containsText" text="超支"><formula>NOT(ISERROR(SEARCH("超支",C2)))</formula></cfRule></conditionalFormatting>
<conditionalFormatting sqref="D2:D6"><cfRule type="dataBar" priority="8"><dataBar showValue="1"><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>
<conditionalFormatting sqref="E2:E6"><cfRule type="expression" dxfId="5" priority="9"><formula>\$E2&gt;10</formula></cfRule><cfRule type="top10" dxfId="6" priority="10" rank="2" bottom="1"/></conditionalFormatting>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${MAIN_NS}">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border/></borders>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs>
${DXF_BLOCK}
</styleSheet>`;

async function makeWorkbookWithCf() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="看板" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", STYLES_XML);
  zip.file("xl/worksheets/sheet1.xml", SHEET_XML);
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

test("parseSqref handles multi-range, absolute refs and whole column/row clipping", () => {
  assert.deepEqual(parseSqref("$A$1:$B$2 D5"), [
    { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
    { startRow: 4, endRow: 4, startColumn: 3, endColumn: 3 },
  ]);
  assert.deepEqual(parseSqref("H:H", { maxRows: 5, maxCols: 10 }), [{ startRow: 0, endRow: 4, startColumn: 7, endColumn: 7 }]);
  assert.deepEqual(parseSqref("3:4", { maxRows: 10, maxCols: 6 }), [{ startRow: 2, endRow: 3, startColumn: 0, endColumn: 5 }]);
  assert.deepEqual(parseSqref("garbage"), []);
});

test("parseXlsxDxfs maps font/fill/numFmt including solid fgColor and theme fallback", () => {
  const dxfs = parseXlsxDxfs([
    { font: { color: { rgb: "FF9C0006" } }, fill: { patternFill: { bgColor: { rgb: "FFFFC7CE" } } } },
    { font: { b: "", i: "", color: { theme: 4 } }, fill: { patternFill: { patternType: "solid", fgColor: { rgb: "FFDDEBF7" }, bgColor: { rgb: "FFFFFFFF" } } } },
    { numFmt: { numFmtId: "164", formatCode: "0.0%" } },
    { font: { b: { val: "0" } }, fill: { patternFill: { patternType: "solid", fgColor: { rgb: "00E2EFDA" } } } },
  ]);
  assert.equal(dxfs[0].cl.rgb, "#9c0006");
  assert.equal(dxfs[0].bg.rgb, "#ffc7ce");
  assert.equal(dxfs[1].bl, 1);
  assert.equal(dxfs[1].it, 1);
  assert.equal(dxfs[1].cl.rgb, "#4472c4");
  assert.equal(dxfs[1].bg.rgb, "#ddebf7");
  assert.deepEqual(dxfs[2].n, { pattern: "0.0%" });
  assert.equal(dxfs[3].bl, undefined);
  assert.equal(dxfs[3].bg.rgb, "#e2efda");
});

test("parseXlsxConditionalFormatting maps cellIs/dataBar/colorScale/iconSet/text/formula/top10 and sorts by priority", () => {
  const dxfs = parseXlsxDxfs([
    { font: { color: { rgb: "FF9C0006" } }, fill: { patternFill: { bgColor: { rgb: "FFFFC7CE" } } } },
    { font: { color: { rgb: "FF9C5700" } }, fill: { patternFill: { bgColor: { rgb: "FFFFE699" } } } },
    { font: { color: { rgb: "FF006100" } }, fill: { patternFill: { bgColor: { rgb: "FFC6EFCE" } } } },
  ]);
  const blocks = SHEET_XML.slice(SHEET_XML.indexOf("<conditionalFormatting"));
  const { rules, warnings } = parseXlsxConditionalFormatting(blocks, dxfs, { maxRows: 6, maxCols: 8 });
  assert.equal(warnings.length, 0);
  assert.equal(rules.length, 10);
  // Priority 1,2,3 are cellIs greaterThan / between / lessThanOrEqual on D2:D6.
  assert.deepEqual(rules[0].ranges, [{ startRow: 1, endRow: 5, startColumn: 3, endColumn: 3 }]);
  assert.equal(rules[0].rule.type, "highlightCell");
  assert.equal(rules[0].rule.subType, "number");
  assert.equal(rules[0].rule.operator, "greaterThan");
  assert.equal(rules[0].rule.value, 0.8);
  assert.deepEqual(rules[0].rule.style.bg, { rgb: "#ffc7ce" });
  assert.deepEqual(rules[1].rule.value, [0.6, 0.8]);
  assert.equal(rules[1].rule.style.cl.rgb, "#9c5700");
  assert.equal(rules[2].rule.operator, "lessThanOrEqual");
  // Priority 4 colorScale, 5 iconSet, 6-7 containsText, 8 dataBar, 9 expression, 10 top10.
  const colorScale = rules[3].rule;
  assert.equal(colorScale.type, "colorScale");
  assert.equal(colorScale.config.length, 3);
  assert.deepEqual(colorScale.config[0], { index: 0, color: "#f8696b", value: { type: "min" } });
  assert.deepEqual(colorScale.config[1].value, { type: "percentile", value: 50 });
  assert.deepEqual(colorScale.config[2].value, { type: "max" });
  const iconSet = rules[4].rule;
  assert.equal(iconSet.type, "iconSet");
  assert.equal(iconSet.isShowValue, true);
  assert.deepEqual(iconSet.config.map((c) => c.iconId), ["2", "1", "0"]);
  assert.equal(iconSet.config[0].iconType, "3Arrows");
  const textRule = rules[5].rule;
  assert.equal(textRule.subType, "text");
  assert.equal(textRule.operator, "containsText");
  assert.equal(textRule.value, "关注");
  const dataBar = rules[7].rule;
  assert.equal(dataBar.type, "dataBar");
  assert.equal(dataBar.isShowValue, true);
  assert.deepEqual(dataBar.config.min, { type: "min" });
  assert.deepEqual(dataBar.config.max, { type: "max" });
  assert.equal(dataBar.config.positiveColor, "#638ec6");
  assert.equal(dataBar.config.nativeColor, "#638ec6");
  assert.equal(dataBar.config.isGradient, true);
  assert.equal(rules[8].rule.subType, "formula");
  assert.equal(rules[8].rule.value, "=$E2>10");
  assert.equal(rules[9].rule.subType, "rank");
  assert.deepEqual({ isBottom: rules[9].rule.isBottom, isPercent: rules[9].rule.isPercent, value: rules[9].rule.value }, { isBottom: true, isPercent: false, value: 2 });
});

test("parseXlsxConditionalFormatting degrades cellIs cell reference to formula rule and reports unknown types", () => {
  const xml = `<conditionalFormatting sqref="B2:B4"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>$H$2</formula></cfRule><cfRule type="mystery" priority="2"/></conditionalFormatting>`;
  const { rules, warnings } = parseXlsxConditionalFormatting(xml, [{}], { maxRows: 10, maxCols: 10 });
  assert.equal(rules.length, 1);
  assert.equal(rules[0].rule.subType, "formula");
  assert.equal(rules[0].rule.value, "=B2>$H$2");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /mystery/);
});

test("xlsx extras → snapshot resources → template export keeps original conditional formatting XML", async () => {
  const bytes = await makeWorkbookWithCf();
  const extras = await parseXlsxExtras(bytes);
  const sheetExtra = extras.sheets["看板"];
  assert.equal(sheetExtra.conditionalFormattingCount, 5);
  assert.equal(sheetExtra.conditionalFormatting.length, 10);
  assert.deepEqual(sheetExtra.conditionalFormattingWarnings, undefined);

  const book = XLSX.read(Buffer.from(bytes), { type: "buffer" });
  const snapshot = workbookToSnapshot(book, extras);
  // 单元格类型随快照写入：文本 STRING=1、数值 NUMBER=2；数据条等数值型条件格式依赖 t。
  assert.equal(snapshot.sheets["sheet-0"].cellData[0][0].t, 1);
  assert.equal(snapshot.sheets["sheet-0"].cellData[1][1].t, 2);
  assert.ok(Array.isArray(snapshot.resources));
  const res = snapshot.resources.find((r) => r.name === SHEET_CONDITIONAL_FORMATTING_PLUGIN);
  assert.ok(res, "snapshot should carry SHEET_CONDITIONAL_FORMATTING_PLUGIN resource");
  const map = JSON.parse(res.data);
  assert.equal(map["sheet-0"].length, 10);
  assert.equal(map["sheet-0"][0].cfId, "xlsx-cf-1");
  assert.equal(map["sheet-0"][0].rule.operator, "greaterThan");

  const out = await snapshotToXlsxBytes(snapshot, bytes);
  const zip = await JSZip.loadAsync(out);
  const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.equal((sheetXml.match(/<conditionalFormatting\b/g) || []).length, 5);
  assert.equal((sheetXml.match(/<cfRule\b/g) || []).length, 10);
  assert.match(sheetXml, /<cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan">/);
  assert.match(sheetXml, /<cfRule type="dataBar" priority="8">/);
  const stylesXml = await zip.file("xl/styles.xml").async("string");
  assert.match(stylesXml, /<dxfs count="7">/);
  assert.match(stylesXml, /rgb="FFFFC7CE"/);

  // 保存后的值仍然正确（模板回写未破坏数据）
  const reloaded = XLSX.read(Buffer.from(out), { type: "buffer" });
  assert.equal(reloaded.Sheets["看板"].D2.v, 0.92);
  assert.equal(reloaded.Sheets["看板"].C2.v, "超支预警");
});
