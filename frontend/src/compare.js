// Stock compare: pick symbols and metrics, then compare value / yoy / qoq
// in one fixed-column table.
import { getLang, tr } from "./i18n.js";

let generation = 0;

const BASIS = [
  ["cumulative", tr("累积", "Cumulative")],
  ["single", tr("单季", "Single")],
  ["half", tr("半年", "Half")],
  ["year", tr("全年", "Year")],
];

const RANGES = [
  ["3", tr("过去 3 年", "3 years")],
  ["5", tr("过去 5 年", "5 years")],
  ["10", tr("过去 10 年", "10 years")],
];

//: Metrics pre-selected in the 自选 group on first open.
const DEFAULT_METRICS = ["revenue", "gross_margin", "debt_to_assets", "net_cash_operate"];

const KIND_LABEL = {
  ratio: tr("比率", "Ratios"),
  turnover: tr("周转 / 回报", "Turnover"),
  duration: tr("流量", "Flows"),
  instant: tr("时点", "Balances"),
};

//: Units the engine treats as ratio-like: yoy/qoq are a difference, not growth.
const RATIO_LIKE_UNITS = new Set(["percent", "multiple", "times", "days"]);

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const locale = () => (getLang() === "en" ? "en" : "zh-CN");
const sign = (v) => (v >= 0 ? "+" : "");

function unitText(unit) {
  if (unit === "yuan") return "亿元";
  if (unit === "percent") return "%";
  if (unit === "multiple") return "倍";
  if (unit === "times") return "次";
  if (unit === "days") return "天";
  if (unit === "yuan_per_share") return "元/股";
  return "";
}

function fmtValue(v, unit) {
  if (v == null) return '<span class="muted">—</span>';
  if (unit === "yuan") return (v / 1e8).toFixed(2);
  if (unit === "percent") return (v * 100).toFixed(2);
  if (unit === "multiple" || unit === "times") return v.toFixed(2);
  if (unit === "days") return v.toFixed(1);
  return v.toLocaleString(locale(), { maximumFractionDigits: 3 });
}

function fmtDelta(v, unit, th) {
  if (v == null) return '<span class="muted">—</span>';
  let text;
  if (RATIO_LIKE_UNITS.has(unit)) {
    if (unit === "percent") text = `${sign(v)}${(v * 100).toFixed(2)}`;
    else if (unit === "multiple" || unit === "times") text = `${sign(v)}${v.toFixed(2)}`;
    else text = `${sign(v)}${v.toFixed(1)}`; // days
  } else {
    text = `${sign(v)}${(v * 100).toFixed(2)}`;
  }
  const a = Math.abs(v);
  const dir = v > 0.0001 ? "up" : v < -0.0001 ? "down" : "flat";
  let sig = false;
  if (unit === "yuan" || unit === "yuan_per_share") sig = a >= th.growth / 100;
  else if (unit === "percent") sig = a >= th.ratio / 100;
  else if (unit === "days") sig = a >= 30;
  else sig = a >= 0.5; // multiple / times
  const cls = dir === "flat" ? "delta-flat" : `delta-${dir}${sig ? " sig" : ""}`;
  return `<span class="${cls}">${text}</span>`;
}

export function closeCompare() {
  generation += 1;
}

export async function renderCompare(ctx) {
  const seq = ++generation;
  const live = () => seq === generation;

  ctx.setPage(
    `<section class="page-heading">
      <div class="heading-row"><h1>${tr("选股对比", "Compare")}</h1></div>
      <p class="muted">${tr("选择标的与指标，对比同一指标的值、同比、环比。", "Pick symbols and metrics to compare value, YoY and QoQ.")}</p>
    </section>
    <section class="surface-panel compare-panel">
      <div class="field">
        <label>${tr("标的", "Symbols")}</label>
        <div class="chip-row" id="cmp-symbols"><span class="muted">${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code, e.g. 600519")}</span></div>
        <div class="symbol-search">
          <input id="cmp-search" type="text" placeholder="${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code, e.g. 600519")}" autocomplete="off" />
          <div id="cmp-suggest" class="suggest"></div>
        </div>
        <a id="cmp-to-val" class="val-link" href="#/valuation" style="display:none">${tr("查看估值 →", "Valuation →")}</a>
      </div>
      <div class="field">
        <label>${tr("指标", "Metrics")}</label>
        <div class="symbol-search">
          <input id="cmp-metric-search" type="text" placeholder="${tr("搜索指标：输入 code 或中文名", "Search metric by code or name")}" autocomplete="off" />
          <div id="cmp-metric-suggest" class="suggest"></div>
        </div>
        <div id="cmp-metrics" class="metric-groups">
          <div class="metric-group">
            <strong>${tr("自选", "Picked")}</strong>
            <div id="cmp-custom-metrics" class="metric-sub"><span class="muted">${tr("搜索并点击指标添加到自选", "Search and click a metric to add it here")}</span></div>
          </div>
        </div>
      </div>
      <div class="field field-row">
        <label>${tr("口径", "Basis")}</label>
        <div class="radio-row">${BASIS.map(([k, label]) => `<label><input type="radio" name="cmp-basis" value="${k}"${k === "single" ? " checked" : ""}> ${label}</label>`).join("")}</div>
      </div>
      <div class="field field-row">
        <label>${tr("时间", "Range")}</label>
        <div class="radio-row">${RANGES.map(([k, label], i) => `<label><input type="radio" name="cmp-range" value="${k}"${i === 1 ? " checked" : ""}> ${label}</label>`).join("")}</div>
      </div>
      <div class="field-actions">
        <button type="button" class="button button-primary" id="cmp-run">${tr("对比", "Compare")}</button>
      </div>
    </section>
    <div id="cmp-results"></div>`,
    "compare",
  );

  const selected = []; // symbol codes, in selection order
  const names = new Map(); // symbol -> display name
  const thresholds = { growth: 10, ratio: 5 }; // significance thresholds
  let lastResult = null; // {rows, symbols, names, metricOrder}

  function renderTable() {
    if (!lastResult) return;
    showResults(
      comparisonTable(lastResult.rows, lastResult.symbols, lastResult.names, lastResult.metricOrder, thresholds),
    );
  }

  let catalog = [];
  try {
    catalog = (await ctx.api("/api/financial-metrics/metrics")).metrics || [];
  } catch (err) {
    if (live()) showResults(`<p class="err">${esc(err.message)}</p>`);
    return;
  }
  if (!live()) return;

  renderPresetGroups(catalog.filter((m) => !DEFAULT_METRICS.includes(m.code)));
  for (const code of DEFAULT_METRICS) {
    const m = catalog.find((x) => x.code === code);
    if (m) addMetric(m.code, m.label, m.unit);
  }

  // --- symbol search -------------------------------------------------------
  bindSearch(
    ctx,
    live,
    "#cmp-search",
    "#cmp-suggest",
    (q) => `/api/instruments/search?q=${encodeURIComponent(q)}`,
    (body) => body.symbols.map((s) => ({ code: s.symbol, label: s.name, hint: s.symbol })),
    (code, label) => {
      if (!selected.includes(code)) selected.push(code);
      names.set(code, label || code);
      paintSymbols();
    },
  );

  function paintSymbols() {
    document.getElementById("cmp-symbols").innerHTML = selected.length
      ? selected.map((s) => `<span class="chip">${esc(names.get(s) || s)} <button type="button" data-remove="${esc(s)}">×</button></span>`).join("")
      : `<span class="muted">${tr("尚未选择标的", "No symbols yet")}</span>`;
    document.querySelectorAll("#cmp-symbols [data-remove]").forEach((b) => b.addEventListener("click", () => removeSymbol(b.dataset.remove)));
    const valLink = document.getElementById("cmp-to-val");
    if (valLink) {
      valLink.style.display = selected.length ? "inline-block" : "none";
      valLink.href = selected.length ? `#/valuation?symbols=${encodeURIComponent(selected.join(","))}` : "#/valuation";
    }
  }
  function removeSymbol(symbol) {
    const i = selected.indexOf(symbol);
    if (i >= 0) selected.splice(i, 1);
    paintSymbols();
  }

  // --- metric search -------------------------------------------------------
  bindSearch(
    ctx,
    live,
    "#cmp-metric-search",
    "#cmp-metric-suggest",
    (q) => `/api/financial-metrics/search?q=${encodeURIComponent(q)}`,
    (body) => body.metrics.map((m) => ({ code: m.code, label: m.label, hint: m.code, unit: m.unit })),
    (code, label, extra) => addMetric(code, label, extra.unit),
  );

  function addMetric(code, label, unit) {
    const existing = document.querySelector(`#cmp-metrics input[data-metric="${CSS.escape(code)}"]`);
    if (existing) { existing.checked = true; return; }
    const host = document.getElementById("cmp-custom-metrics");
    if (!host.querySelector("input")) host.innerHTML = "";
    const box = document.createElement("label");
    box.className = "check";
    box.innerHTML = `<input type="checkbox" data-metric="${esc(code)}" data-unit="${esc(unit || "yuan")}" checked> <span class="check-body"><span class="check-label">${esc(label)}</span><code class="muted">${esc(code)}</code></span>`;
    host.appendChild(box);
  }

  // --- PDF links (delegated; results are re-rendered into the same host) ---
  document.getElementById("cmp-results").addEventListener("click", async (e) => {
    const link = e.target.closest("[data-pdf]");
    if (!link) return;
    e.preventDefault();
    try {
      const body = await ctx.api(
        `/api/reports/pdf?symbol=${encodeURIComponent(link.dataset.symbol)}&report_period=${encodeURIComponent(link.dataset.period)}`,
      );
      window.open(body.url, "_blank", "noopener");
    } catch (err) {
      window.alert(err.message);
    }
  });

  // --- threshold +/- (delegated; re-renders the table with new thresholds) ---
  document.getElementById("cmp-results").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-th]");
    if (!btn) return;
    const key = btn.dataset.th; // "growth" | "ratio"
    const delta = Number(btn.dataset.delta);
    thresholds[key] = Math.max(0, thresholds[key] + delta);
    renderTable();
  });

  // --- run -----------------------------------------------------------------
  document.getElementById("cmp-run").addEventListener("click", async () => {
    if (!selected.length) { showResults(`<p class="err">${tr("请先选择标的", "Pick at least one symbol")}</p>`); return; }
    const checked = [...document.querySelectorAll("#cmp-metrics input[data-metric]:checked")].map((b) => b.dataset.metric);
    if (!checked.length) { showResults(`<p class="err">${tr("请先选择指标", "Pick at least one metric")}</p>`); return; }
    const basis = document.querySelector('input[name="cmp-basis"]:checked')?.value || "single";
    const range = document.querySelector('input[name="cmp-range"]:checked')?.value || "5";
    const start = String(new Date().getFullYear() - (Number(range) - 1));
    const params = new URLSearchParams({ symbols: selected.join(","), metrics: checked.join(","), basis, start });
    showResults(`<p class="muted">${tr("查询中…", "Querying…")}</p>`);
    try {
      const body = await ctx.api(`/api/financial-metrics?${params}`);
      if (!live()) return;
      lastResult = { rows: body.rows, symbols: [...selected], names: new Map(names), metricOrder: checked };
      renderTable();
    } catch (err) {
      if (live()) showResults(`<p class="err">${esc(err.message)}</p>`);
    }
  });
}

function showResults(html) {
  const host = document.getElementById("cmp-results");
  if (host) host.innerHTML = html;
}

function renderPresetGroups(catalog) {
  const host = document.getElementById("cmp-metrics");
  const groups = {};
  for (const m of catalog) (groups[m.kind] ||= []).push(m);
  const html = Object.keys(groups)
    .map(
      (kind) => `<div class="metric-group"><strong>${esc(KIND_LABEL[kind] || kind)}</strong>${groups[kind]
        .map((m) => `<label class="check"><input type="checkbox" data-metric="${esc(m.code)}" data-unit="${esc(m.unit)}"> <span class="check-body"><span class="check-label">${esc(m.label)}</span><code class="muted">${esc(m.code)}</code></span></label>`)
        .join("")}</div>`,
    )
    .join("");
  host.insertAdjacentHTML("beforeend", html);
}

// Debounced type-to-search for both symbols and metrics.
function bindSearch(ctx, live, inputSel, suggestSel, urlFor, mapItems, onPick) {
  const input = document.querySelector(inputSel);
  const suggest = document.querySelector(suggestSel);
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { suggest.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      const mySeq = generation;
      try {
        const body = await ctx.api(urlFor(q));
        if (!live() || generation !== mySeq || input.value.trim() !== q) return;
        const items = mapItems(body);
        suggest.innerHTML = items.length
          ? items.map((it) => `<button type="button" class="suggest-item" data-code="${esc(it.code)}" data-label="${esc(it.label)}" data-unit="${esc(it.unit || "")}"><span>${esc(it.label)}</span> <code class="muted">${esc(it.hint || it.code)}</code></button>`).join("")
          : `<div class="muted">${tr("无匹配", "No match")}</div>`;
      } catch (err) {
        if (live()) suggest.innerHTML = `<div class="err">${esc(err.message)}</div>`;
      }
    }, 250);
  });
  suggest.addEventListener("click", (e) => {
    const item = e.target.closest("[data-code]");
    if (!item) return;
    onPick(item.dataset.code, item.dataset.label, { unit: item.dataset.unit });
    input.value = "";
    suggest.innerHTML = "";
  });
}

// Pivot into one grouped-header table: rows are (指标, 标的) with the metric
// cell merged across symbols; each report period is a first-level header over
// its 值/同比/环比 three sub-columns.
function comparisonTable(rows, symbols, names, metricOrder, thresholds) {
  const periods = [...new Set(rows.map((r) => r.report_period))].sort((a, b) => (a < b ? 1 : -1)); // newest first
  const cell = new Map(rows.map((r) => [`${r.metric}|${r.symbol}|${r.report_period}`, r]));
  const metrics = metricOrder.filter((m) => rows.some((r) => r.metric === m));
  const firstSymbol = symbols[0];

  const thead = `<thead>
    <tr>
      <th rowspan="2">${tr("指标", "Metric")}</th>
      <th rowspan="2">${tr("标的", "Symbol")}</th>
      ${periods
        .map(
          (p) =>
            `<th colspan="3">${esc(p)} <a href="#" class="pdf-link" data-pdf data-symbol="${esc(firstSymbol)}" data-period="${esc(p)}" title="${tr("下载报告 PDF", "Download report PDF")}">PDF</a></th>`,
        )
        .join("")}
    </tr>
    <tr>
      ${periods
        .map(
          () =>
            `<th class="n">${tr("值", "Value")}</th><th class="n">${tr("同比", "YoY")}</th><th class="n">${tr("环比", "QoQ")}</th>`,
        )
        .join("")}
    </tr>
  </thead>`;

  const bodyRows = [];
  for (const metric of metrics) {
    const sample = rows.find((r) => r.metric === metric);
    const unit = sample.unit;
    const label = sample.label;
    const span = symbols.length;
    for (let i = 0; i < span; i++) {
      const symbol = symbols[i];
      const metricCell =
        i === 0
          ? `<td rowspan="${span}">${esc(label)} <code class="muted">${esc(metric)}</code> <span class="muted">${unitText(unit)}</span></td>`
          : "";
      const cells = periods
        .map((p) => {
          const r = cell.get(`${metric}|${symbol}|${p}`);
          return `<td class="n">${fmtValue(r?.value, unit)}</td><td class="n">${fmtDelta(r?.yoy, unit, thresholds)}</td><td class="n">${fmtDelta(r?.qoq, unit, thresholds)}</td>`;
        })
        .join("");
      bodyRows.push(`<tr>
        ${metricCell}
        <td>${esc(names.get(symbol) || symbol)} <code class="muted">${esc(symbol)}</code></td>
        ${cells}
      </tr>`);
    }
  }
  const tbody = bodyRows.length
    ? `<tbody>${bodyRows.join("")}</tbody>`
    : `<tbody><tr><td colspan="${2 + periods.length * 3}" class="empty-table"><span>${tr("该区间无数据", "No data for this range")}</span></td></tr></tbody>`;

  const thBar = `<div class="th-bar">
    <span class="th-label">${tr("显著阈值", "Threshold")}</span>
    <span class="th-item"><span class="th-name">${tr("增速", "Growth")}</span><button type="button" class="th-btn" data-th="growth" data-delta="-1">−</button><b>±${thresholds.growth}%</b><button type="button" class="th-btn" data-th="growth" data-delta="1">+</button></span>
    <span class="th-item"><span class="th-name">${tr("比率", "Ratio")}</span><button type="button" class="th-btn" data-th="ratio" data-delta="-1">−</button><b>±${thresholds.ratio}pp</b><button type="button" class="th-btn" data-th="ratio" data-delta="1">+</button></span>
    <span class="th-label">${tr("红涨绿跌", "red up / green down")}</span>
  </div>`;

  const note = `<p class="muted compare-note">${tr("注：数值单位见指标列；同比/环比——金额类为增速(%)，比率/周转类为差值(pp/次/天)。", "Note: value unit is in the metric column; YoY/QoQ — % growth for amounts, absolute change (pp/times/days) for ratios.")}</p>`;

  return `<section class="surface-panel compare-panel">${thBar}${note}<div class="scroll"><table class="compare-table">${thead}${tbody}</table></div></section>`;
}
