// Stock compare: pick symbols and metrics, then compare value / yoy / qoq
// across them in one table per metric.
import { getLang, tr } from "./i18n.js";

let generation = 0;

const BASIS = [
  ["cumulative", tr("累积", "Cumulative")],
  ["single", tr("单季", "Single")],
  ["half", tr("半年", "Half")],
  ["year", tr("全年", "Year")],
];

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

function fmtValue(v, unit) {
  if (v == null) return '<span class="muted">—</span>';
  if (unit === "yuan") return `${(v / 1e8).toFixed(2)}<span class="muted"> 亿</span>`;
  if (unit === "percent") return `${(v * 100).toFixed(2)}%`;
  if (unit === "multiple") return `${v.toFixed(2)}x`;
  if (unit === "times") return `${v.toFixed(2)}`;
  if (unit === "days") return `${v.toFixed(1)}`;
  return v.toLocaleString(locale(), { maximumFractionDigits: 3 });
}

function fmtDelta(v, unit) {
  if (v == null) return '<span class="muted">—</span>';
  if (RATIO_LIKE_UNITS.has(unit)) {
    if (unit === "percent") return `${sign(v)}${(v * 100).toFixed(2)}pp`;
    if (unit === "multiple" || unit === "times") return `${sign(v)}${v.toFixed(2)}`;
    return `${sign(v)}${v.toFixed(1)}`; // days
  }
  return `${sign(v)}${(v * 100).toFixed(2)}%`;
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
        <div class="chip-row" id="cmp-symbols"></div>
        <div class="symbol-search">
          <input id="cmp-search" type="text" placeholder="${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code, e.g. 600519")}" autocomplete="off" />
          <div id="cmp-suggest" class="suggest"></div>
        </div>
        <div class="symbol-raw">
          <input id="cmp-raw" type="text" placeholder="${tr("或直接输入代码，逗号分隔：600519.SH,000858.SZ", "Or paste codes, comma-separated: 600519.SH,000858.SZ")}" />
          <button type="button" class="button button-ghost" id="cmp-add-codes">${tr("添加", "Add")}</button>
        </div>
      </div>
      <div class="field">
        <label>${tr("指标", "Metrics")}</label>
        <div id="cmp-metrics" class="metric-groups"></div>
        <div class="symbol-raw">
          <input id="cmp-custom" type="text" placeholder="${tr("自定义 item_code，如 contract_liab / income:netprofit", "Custom item_code, e.g. contract_liab")}" />
          <button type="button" class="button button-ghost" id="cmp-add-metric">${tr("添加", "Add")}</button>
        </div>
      </div>
      <div class="field field-row">
        <label>${tr("口径", "Basis")}</label>
        <div class="radio-row" id="cmp-basis">${BASIS.map(([k, label], i) => `<label><input type="radio" name="cmp-basis" value="${k}"${i === 0 ? " checked" : ""}> ${label}</label>`).join("")}</div>
      </div>
      <div class="field field-row">
        <label>${tr("时间", "Range")}</label>
        <input id="cmp-start" type="text" placeholder="2020" style="width:8em" />
        <span class="muted">—</span>
        <input id="cmp-end" type="text" placeholder="${tr("至今", "now")}" style="width:8em" />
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

  let catalog = [];
  try {
    catalog = (await ctx.api("/api/financial-metrics/metrics")).metrics || [];
  } catch (err) {
    if (live()) renderResults(ctx, `<p class="err">${esc(err.message)}</p>`);
    return;
  }
  if (!live()) return;

  // --- metric picker -------------------------------------------------------
  const metricHost = document.getElementById("cmp-metrics");
  const groups = {};
  for (const m of catalog) (groups[m.kind] ||= []).push(m);
  metricHost.innerHTML = Object.keys(groups)
    .map(
      (kind) => `<div class="metric-group"><strong>${esc(KIND_LABEL[kind] || kind)}</strong>${groups[kind]
        .map(
          (m) => `<label class="check"><input type="checkbox" data-metric="${esc(m.code)}" data-unit="${esc(m.unit)}"> <span>${esc(m.label)}</span> <code class="muted">${esc(m.code)}</code></label>`,
        )
        .join("")}</div>`,
    )
    .join("");

  // --- symbol search -------------------------------------------------------
  const searchInput = document.getElementById("cmp-search");
  const suggestHost = document.getElementById("cmp-suggest");
  let timer = null;
  searchInput.addEventListener("input", () => {
    clearTimeout(timer);
    const q = searchInput.value.trim();
    if (!q) { suggestHost.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      const mySeq = seq;
      try {
        const body = await ctx.api(`/api/instruments/search?q=${encodeURIComponent(q)}`);
        if (!live() || mySeq !== seq || searchInput.value.trim() !== q) return;
        suggestHost.innerHTML = body.symbols.length
          ? body.symbols.map((s) => `<button type="button" class="suggest-item" data-symbol="${esc(s.symbol)}" data-name="${esc(s.name)}">${esc(s.symbol)} · ${esc(s.name)}</button>`).join("")
          : `<div class="muted">${tr("无匹配", "No match")}</div>`;
      } catch (err) {
        if (live()) suggestHost.innerHTML = `<div class="err">${esc(err.message)}</div>`;
      }
    }, 250);
  });
  suggestHost.addEventListener("click", (e) => {
    const item = e.target.closest("[data-symbol]");
    if (!item) return;
    addSymbol(item.dataset.symbol, item.dataset.name);
    searchInput.value = "";
    suggestHost.innerHTML = "";
  });

  function addSymbol(symbol, name) {
    if (!selected.includes(symbol)) selected.push(symbol);
    names.set(symbol, name || symbol);
    paintSymbols();
  }
  function removeSymbol(symbol) {
    const i = selected.indexOf(symbol);
    if (i >= 0) selected.splice(i, 1);
    paintSymbols();
  }
  function paintSymbols() {
    document.getElementById("cmp-symbols").innerHTML = selected.length
      ? selected.map((s) => `<span class="chip">${esc(names.get(s) || s)} <button type="button" data-remove="${esc(s)}">×</button></span>`).join("")
      : `<span class="muted">${tr("尚未选择标的", "No symbols yet")}</span>`;
    document.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => removeSymbol(b.dataset.remove)));
  }
  paintSymbols();

  document.getElementById("cmp-add-codes").addEventListener("click", () => {
    const raw = document.getElementById("cmp-raw").value;
    for (const code of raw.split(",").map((s) => s.trim()).filter(Boolean)) addSymbol(code, code);
    document.getElementById("cmp-raw").value = "";
  });

  // --- custom metric -------------------------------------------------------
  document.getElementById("cmp-add-metric").addEventListener("click", () => {
    const code = document.getElementById("cmp-custom").value.trim();
    if (!code) return;
    let box = document.querySelector(`[data-metric="${CSS.escape(code)}"]`);
    if (!box) {
      const group = metricHost.querySelector(".metric-group") || metricHost;
      const label = document.createElement("label");
      label.className = "check";
      label.innerHTML = `<input type="checkbox" data-metric="${esc(code)}" data-unit="yuan" checked> <span>${esc(code)}</span>`;
      group.appendChild(label);
      box = label.querySelector("input");
    }
    box.checked = true;
    document.getElementById("cmp-custom").value = "";
  });

  // --- run -----------------------------------------------------------------
  document.getElementById("cmp-run").addEventListener("click", async () => {
    if (!selected.length) { renderResults(ctx, `<p class="err">${tr("请先选择标的", "Pick at least one symbol")}</p>`); return; }
    const checked = [...document.querySelectorAll("#cmp-metrics input[data-metric]:checked")].map((b) => b.dataset.metric);
    if (!checked.length) { renderResults(ctx, `<p class="err">${tr("请先选择指标", "Pick at least one metric")}</p>`); return; }
    const basis = document.querySelector('input[name="cmp-basis"]:checked')?.value || "cumulative";
    const start = document.getElementById("cmp-start").value.trim();
    const end = document.getElementById("cmp-end").value.trim();
    const params = new URLSearchParams({ symbols: selected.join(","), metrics: checked.join(","), basis });
    if (start) params.set("start", start);
    if (end) params.set("end", end);
    renderResults(ctx, `<p class="muted">${tr("查询中…", "Querying…")}</p>`);
    try {
      const body = await ctx.api(`/api/financial-metrics?${params}`);
      if (!live()) return;
      renderResults(ctx, comparisonHtml(body.rows, selected, names, checked, ctx.dataTable));
    } catch (err) {
      if (live()) renderResults(ctx, `<p class="err">${esc(err.message)}</p>`);
    }
  });
}

function renderResults(ctx, html) {
  const host = document.getElementById("cmp-results");
  if (host) host.innerHTML = html;
}

// Pivot the long table into one comparison table per metric.
function comparisonHtml(rows, symbols, names, metricOrder, dataTable) {
  const byMetric = new Map();
  for (const row of rows) {
    if (!byMetric.has(row.metric)) byMetric.set(row.metric, []);
    byMetric.get(row.metric).push(row);
  }
  // Keep the user's metric order; metrics not in the order (custom) go last.
  const ordered = [
    ...metricOrder.filter((m) => byMetric.has(m)),
    ...[...byMetric.keys()].filter((m) => !metricOrder.includes(m)),
  ];
  return ordered
    .map((metric) => {
      const metricRows = byMetric.get(metric);
      const unit = metricRows[0].unit;
      const label = metricRows[0].label;
      const periods = [...new Set(metricRows.map((r) => r.report_period))].sort();
      const cell = new Map(metricRows.map((r) => [`${r.symbol}|${r.report_period}`, r]));
      const cols = [
        tr("报告期", "Period"),
        ...symbols.flatMap((s) => [
          { h: `${s} · ${tr("值", "Value")}`, n: true },
          { h: tr("同比", "YoY"), n: true },
          { h: tr("环比", "QoQ"), n: true },
        ]),
      ];
      const legend = symbols.map((s) => `${esc(s)} ${esc(names.get(s) || "")}`.trim()).join("　|　");
      const body = periods.map(
        (p) => `<tr><td>${esc(p)}</td>${symbols
          .map((s) => {
            const r = cell.get(`${s}|${p}`);
            return `<td class="n">${fmtValue(r?.value, unit)}</td><td class="n">${fmtDelta(r?.yoy, unit)}</td><td class="n">${fmtDelta(r?.qoq, unit)}</td>`;
          })
          .join("")}</tr>`,
      );
      return `<section class="surface-panel compare-panel"><h2>${esc(label)} <code class="muted">${esc(metric)}</code></h2><p class="muted">${legend}</p>${dataTable(cols, body, tr("该指标无数据", "No data for this metric"))}</section>`;
    })
    .join("");
}
