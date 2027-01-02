import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";

import { parseXlsxCharts } from "../dist/xlsxChartParser.js";
import { buildChartModel, buildVChartSpec, parseSheetRangeRef } from "../dist/SheetChartLayer.js";
import { formatCompactNumber, formatFullNumber, getChartTheme } from "../dist/chartTheme.js";

const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function titleXml(title) {
  return `<title><tx><rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></rich></tx></title>`;
}

function chartXml(kind, title, seriesXml, extra = "") {
  const tag = kind === "doughnut" ? "doughnutChart" : kind === "radar" ? "radarChart" : `${kind}Chart`;
  const barDir = kind === "bar" ? '<barDir val="col"/><grouping val="clustered"/>' : "";
  return `<chartSpace xmlns:a="${A_NS}" xmlns="${C_NS}"><chart>${titleXml(title)}<plotArea><${tag}>${barDir}${seriesXml}${extra}</${tag}></plotArea></chart></chartSpace>`;
}

function seriesXml({ idx = 0, nameRef, catRef, valRef }) {
  return `<ser><idx val="${idx}"/><order val="${idx}"/><tx><strRef><f>${nameRef}</f></strRef></tx><cat><numRef><f>${catRef}</f></numRef></cat><val><numRef><f>${valRef}</f></numRef></val></ser>`;
}

/** 构造一个含 2 个工作表的最小 xlsx，图表全部挂在第二个工作表（sheetIndex=1） */
async function makeWorkbook(chartDefs) {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${R_NS}"><sheets><sheet name="月度总览" sheetId="1" r:id="rId1"/><sheet name="看板" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="worksheet" Target="/xl/worksheets/sheet1.xml" Id="rId1"/><Relationship Type="worksheet" Target="/xl/worksheets/sheet2.xml" Id="rId2"/></Relationships>`,
  );
  zip.file("xl/worksheets/sheet1.xml", "<worksheet/>");
  zip.file("xl/worksheets/sheet2.xml", `<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><drawing r:id="rId1"/></worksheet>`);
  zip.file(
    "xl/worksheets/_rels/sheet2.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="drawing" Target="/xl/drawings/drawing1.xml" Id="rId1"/></Relationships>`,
  );
  const anchors = [];
  const drawingRels = [];
  chartDefs.forEach((def, i) => {
    const rid = `rId${i + 1}`;
    zip.file(`xl/charts/chart${i + 1}.xml`, def.xml);
    chartDefs[i] = { ...def, i, rid };
    anchors.push(
      `<oneCellAnchor><from><col>11</col><colOff>0</colOff><row>${10 + i * 18}</row><rowOff>0</rowOff></from><ext cx="5580000" cy="2592000"/><graphicFrame><a:graphic><a:graphicData uri="chart"><c:chart r:id="${rid}"/></a:graphicData></a:graphic></graphicFrame></oneCellAnchor>`,
    );
    drawingRels.push(
      `<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/xl/charts/chart${i + 1}.xml" Id="${rid}"/>`,
    );
  });
  zip.file(
    "xl/drawings/drawing1.xml",
    `<wsDr xmlns:a="${A_NS}" xmlns:c="${C_NS}" xmlns:r="${R_NS}">${anchors.join("")}</wsDr>`,
  );
  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawingRels.join("")}</Relationships>`,
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

test("parseXlsxCharts parses bar/line/pie/doughnut/unsupported from one workbook", async () => {
  const ref = { nameRef: "'月度总览'!$C$1", catRef: "'月度总览'!$A$2:$A$3", valRef: "'月度总览'!$C$2:$C$3" };
  const bytes = await makeWorkbook([
    { xml: chartXml("bar", "部门成本", seriesXml(ref)) },
    {
      xml: chartXml(
        "line",
        "成本与预算",
        seriesXml(ref) + seriesXml({ ...ref, idx: 1, nameRef: "'月度总览'!$D$1", valRef: "'月度总览'!$D$2:$D$3" }),
      ),
    },
    { xml: chartXml("pie", "成本占比", seriesXml(ref)) },
    { xml: chartXml("doughnut", "成本结构", seriesXml(ref), '<holeSize val="52"/>') },
    { xml: chartXml("radar", "能力雷达", seriesXml(ref)) },
    { xml: chartXml("area", "成本面积", seriesXml(ref)) },
  ]);
  const defs = await parseXlsxCharts(bytes);
  assert.equal(defs.length, 6);
  assert.deepEqual(
    defs.map((d) => [d.kind, d.sourceType, d.title, d.sheetIndex, d.sheetName]),
    [
      ["bar", "barChart", "部门成本", 1, "看板"],
      ["line", "lineChart", "成本与预算", 1, "看板"],
      ["pie", "pieChart", "成本占比", 1, "看板"],
      ["doughnut", "doughnutChart", "成本结构", 1, "看板"],
      ["unsupported", "radarChart", "能力雷达", 1, "看板"],
      ["area", "areaChart", "成本面积", 1, "看板"],
    ],
  );
  assert.equal(defs[0].barDir, "col");
  assert.equal(defs[5].barDir, undefined);
  assert.equal(defs[1].series.length, 2);
  assert.equal(defs[1].series[1].valRef, "'月度总览'!$D$2:$D$3");
  assert.equal(defs[0].anchor.fromCol, 11);
  assert.equal(defs[0].anchor.fromRow, 10);
  assert.equal(defs[0].anchor.extCx, 5580000);
  assert.equal(defs[0].anchor.extCy, 2592000);
  assert.equal(defs[1].anchor.fromRow, 28);
});

test("parseXlsxCharts returns [] for workbooks without charts or invalid bytes", async () => {
  assert.deepEqual(await parseXlsxCharts(new Uint8Array([1, 2, 3])), []);
  const emptyZip = await (async () => {
    const z = new JSZip();
    z.file("xl/workbook.xml", `<workbook xmlns:r="${R_NS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    return new Uint8Array(await z.generateAsync({ type: "uint8array" }));
  })();
  assert.deepEqual(await parseXlsxCharts(emptyZip), []);
});

function fakeWorkbook(dataBySheet) {
  return {
    getSheetByName(name) {
      const data = dataBySheet[name];
      if (!data) return null;
      return {
        getRange(r, c, rows, cols) {
          return {
            getValues() {
              return Array.from({ length: rows }, (_, ri) =>
                Array.from({ length: cols }, (_, ci) => data[r + ri]?.[c + ci] ?? ""),
              );
            },
          };
        },
      };
    },
  };
}

const sampleData = {
  月度总览: [
    ["部门", "工时", "人工成本", "月度预算"],
    ["美术组", 277, 35830, 38000],
    ["程序组", 328, 68300, 80000],
    ["策划组", 74, 10010, 9800],
  ],
};

test("buildChartModel reads titles, categories, multi-series numbers and missing/supported states", () => {
  const wb = fakeWorkbook(sampleData);
  const baseDef = {
    id: "chart-1",
    sheetName: "月度总览",
    sheetIndex: 0,
    kind: "line",
    titleRef: "'月度总览'!$C$1",
    showLegend: true,
    series: [
      { nameRef: "'月度总览'!$C$1", catRef: "'月度总览'!$A$2:$A$4", valRef: "'月度总览'!$C$2:$C$4" },
      { nameRef: "'月度总览'!$D$1", catRef: "'月度总览'!$A$2:$A$4", valRef: "'月度总览'!$D$2:$D$4" },
    ],
    anchor: { fromCol: 11, fromRow: 1, fromColOff: 0, fromRowOff: 0 },
  };
  const model = buildChartModel(wb, baseDef);
  assert.equal(model.title, "人工成本");
  assert.deepEqual(model.categories, ["美术组", "程序组", "策划组"]);
  assert.deepEqual(model.series.map((s) => s.name), ["人工成本", "月度预算"]);
  assert.deepEqual(model.series[0].values, [35830, 68300, 10010]);
  assert.deepEqual(model.series[1].values, [38000, 80000, 9800]);
  assert.equal(model.emptyReason, undefined);

  const unsupported = buildChartModel(wb, { ...baseDef, kind: "unsupported", title: "雷达" });
  assert.match(unsupported.emptyReason, /暂不支持/);

  const empty = buildChartModel(wb, {
    ...baseDef,
    series: [{ name: "空", valRef: "'月度总览'!$E$2:$E$4" }],
  });
  assert.match(empty.emptyReason || "", /没有可读取|没有可绘制|暂无可绘制/);
});

test("buildVChartSpec emits themed VChart specs for bar/line/area/pie/doughnut", () => {
  const tokens = getChartTheme(true);
  const model = {
    id: "chart-1",
    sheetName: "月度总览",
    kind: "bar",
    title: "人工成本",
    showLegend: false,
    categories: ["美术组", "程序组", "策划组"],
    series: [{ name: "人工成本", values: [35830, 68300, 10010] }],
  };
  const bar = buildVChartSpec(model, tokens);
  assert.equal(bar.type, "bar");
  assert.equal(bar.bar.style.cornerRadius[0], 4);
  assert.equal(bar.bar.style.fill, tokens.palette[0]);
  assert.equal(bar.label.style.stroke, "transparent");
  assert.equal(bar.label.style.lineWidth, 0);
  assert.equal(bar.crosshair.xField.line.style.fill, "rgba(255, 255, 255, 0.055)");
  assert.equal(bar.tooltip.style.panel.backgroundColor, tokens.tooltipBg);
  // tooltip formatters
  const title = bar.tooltip.dimension.title.value({ category: "程序组", value: 68300 });
  const value = bar.tooltip.dimension.content[0].value({ category: "程序组", value: 68300 });
  const key = bar.tooltip.dimension.content[0].key({ category: "程序组", value: 68300 });
  assert.equal(title, "程序组");
  assert.equal(value, "68,300");
  assert.equal(key, "人工成本");

  const multi = buildVChartSpec(
    { ...model, kind: "line", showLegend: true, series: [{ name: "成本", values: [1, 2, 3] }, { name: "预算", values: [4, 5, 6] }] },
    tokens,
  );
  assert.equal(multi.type, "line");
  assert.equal(multi.seriesField, "series");
  assert.equal(multi.data[0].values.length, 6);
  assert.equal(multi.legends.visible, true);

  const area = buildVChartSpec({ ...model, kind: "area" }, tokens);
  assert.equal(area.type, "area");
  assert.equal(area.area.style.fillOpacity, 0.16);

  const pie = buildVChartSpec({ ...model, kind: "pie", showLegend: true }, tokens);
  assert.equal(pie.type, "pie");
  assert.equal(pie.innerRadius, 0);
  assert.equal(pie.data[0].values.length, 3);
  assert.equal(pie.legends.visible, true);
  assert.equal(pie.label.visible, false);

  const doughnut = buildVChartSpec({ ...model, kind: "doughnut" }, tokens);
  assert.equal(doughnut.type, "pie");
  assert.equal(doughnut.innerRadius, 0.52);

  const horizontalBar = buildVChartSpec({ ...model, kind: "bar", barDir: "bar" }, tokens);
  assert.equal(horizontalBar.type, "bar");
  assert.equal(horizontalBar.direction, "horizontal");
  assert.equal(horizontalBar.xField, "value");
  assert.equal(horizontalBar.yField, "category");
  assert.equal(horizontalBar.axes[0].orient, "left");
  assert.equal(horizontalBar.axes[0].type, "band");
  assert.equal(horizontalBar.axes[1].orient, "bottom");
  assert.equal(horizontalBar.axes[1].type, "linear");
  assert.deepEqual(horizontalBar.bar.style.cornerRadius, [0, 4, 4, 0]);
  assert.ok(horizontalBar.crosshair.yField, "horizontal bar crosshair should follow category (y) axis");

  const light = getChartTheme(false);
  assert.notEqual(light.cardBg, tokens.cardBg);
  assert.equal(buildVChartSpec(model, light).background, "transparent");
});

test("parseSheetRangeRef handles quoted sheets, $ and ranges; number formatters match Chinese compact style", () => {
  assert.deepEqual(parseSheetRangeRef("'月度 总览'!$A$15:$F$20", "Sheet1"), {
    sheetName: "月度 总览",
    box: { r1: 14, c1: 0, r2: 19, c2: 5 },
  });
  assert.deepEqual(parseSheetRangeRef("=B3", "Sheet1").box, { r1: 2, c1: 1, r2: 2, c2: 1 });
  assert.equal(parseSheetRangeRef("invalid", "Sheet1"), null);
  assert.equal(formatCompactNumber(20000), "2万");
  assert.equal(formatCompactNumber(6500), "6,500");
  assert.equal(formatFullNumber(35830), "35,830");
});
