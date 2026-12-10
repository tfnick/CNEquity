// Stock compare: pick symbols and metrics, then compare value / yoy / qoq
// in one fixed-column table.
import { getLang, tr } from "./i18n.js";
import { valuationLine } from "./charts.js";
import { loadIndustryTree, searchIndustries, industryItemHtml, openIndustryPicker, closeIndustryPicker } from "./industryPicker.js";

let generation = 0;
//: The hover trend card is appended to <body>, so it must be removed on nav
//: (the page's own container is swapped, body children are not).
let trendCardEl = null;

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
const DEFAULT_METRICS = ["revenue", "gross_margin", "net_margin", "debt_to_assets", "net_cash_operate", "inventory_turnover_days", "fixed_assets", "cip", "goodwill", "interest_bearing_debt", "cash_short_debt_ratio"];

const MAX_SYMBOLS = 8;

const KIND_LABEL = {
  ratio: tr("比率", "Ratios"),
  turnover: tr("周转 / 回报", "Turnover"),
  duration: tr("流量", "Flows"),
  instant: tr("时点", "Balances"),
  amount: tr("时点", "Balances"),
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

// Plain-number axis formatters (no HTML), so the hover chart's y-axis and
// tooltip speak the same units as the table's 值 / 同比 / 环比 columns.
function fmtAxisValue(v, unit) {
  if (v == null) return "-";
  if (unit === "yuan") return (v / 1e8).toFixed(2);
  if (unit === "percent") return (v * 100).toFixed(2);
  if (unit === "multiple" || unit === "times") return v.toFixed(2);
  if (unit === "days") return v.toFixed(1);
  if (unit === "yuan_per_share") return v.toFixed(2);
  return v.toLocaleString(locale(), { maximumFractionDigits: 3 });
}

function fmtAxisDelta(v, unit) {
  if (v == null) return "-";
  if (RATIO_LIKE_UNITS.has(unit)) {
    if (unit === "percent") return (v * 100).toFixed(2); // percentage points
    if (unit === "multiple" || unit === "times") return v.toFixed(2);
    return v.toFixed(1); // days
  }
  return (v * 100).toFixed(2); // growth %
}

// Build one multi-symbol line series for a metric from the compare long table.
// `mode` is "value" | "yoy" | "qoq"; `normalize` rebases each symbol's own first
// positive value to 100 so differently sized symbols become shape-comparable.
function buildTrendSeries(rows, symbols, names, metric, mode, normalize) {
  const sample = rows.find((r) => r.metric === metric);
  const unit = sample?.unit || "yuan";
  const periods = [
    ...new Set(rows.filter((r) => r.metric === metric).map((r) => r.report_period)),
  ].sort(); // chronological, oldest first
  const bySymbol = new Map(
    symbols.map((sym) => [
      sym,
      new Map(
        rows
          .filter((r) => r.metric === metric && r.symbol === sym)
          .map((r) => [r.report_period, r]),
      ),
    ]),
  );

  // 定基指数只对「值」有意义；任一标的首期缺失或非正时整体回退绝对值。
  let normOk = normalize && mode === "value";
  if (normOk) {
    for (const sym of symbols) {
      const m = bySymbol.get(sym);
      const first = periods.map((p) => m.get(p)?.value ?? null).find((v) => v != null);
      if (first == null || first <= 0) { normOk = false; break; }
    }
  }

  const series = symbols.map((sym) => {
    const m = bySymbol.get(sym);
    const base = normOk
      ? periods.map((p) => m.get(p)?.value ?? null).find((v) => v != null)
      : null;
    const data = periods.map((p) => {
      const r = m.get(p);
      let v = r == null ? null : mode === "value" ? r.value : mode === "yoy" ? r.yoy : r.qoq;
      if (normOk && v != null) v = (v / base) * 100;
      return [p, v];
    });
    return { name: names.get(sym) || sym, data };
  });

  const yFmt = normOk
    ? (v) => (v == null ? "-" : v.toFixed(1))
    : mode === "value"
      ? (v) => fmtAxisValue(v, unit)
      : (v) => fmtAxisDelta(v, unit);
  const note =
    normalize && !normOk
      ? tr(
          "部分标的首期非正或缺失，定基指数不可用，显示绝对值。",
          "Base period missing or non-positive for some symbols; showing absolute values.",
        )
      : null;
  return { series, unit, yFmt, note };
}

export function closeCompare() {
  generation += 1;
  closeIndustryPicker();
  if (trendCardEl) {
    trendCardEl.remove();
    trendCardEl = null;
  }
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
          <button type="button" class="industry-btn" id="cmp-industry">${tr("按行业选", "By sector")}</button>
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

  let industryTree = [];
  try {
    industryTree = await loadIndustryTree(ctx);
  } catch {
    industryTree = [];
  }

  renderPresetGroups(catalog.filter((m) => !DEFAULT_METRICS.includes(m.code)));
  for (const code of DEFAULT_METRICS) {
    const m = catalog.find((x) => x.code === code);
    if (m) addMetric(m.code, m.label, m.unit);
  }

  // --- symbol search -------------------------------------------------------
  function addSymbols(members) {
    for (const m of members) {
      if (selected.includes(m.symbol)) continue;
      if (selected.length >= MAX_SYMBOLS) {
        window.alert(tr("最多选择 {n} 个标的", "At most {n} symbols").replace("{n}", MAX_SYMBOLS));
        return;
      }
      selected.push(m.symbol);
      names.set(m.symbol, m.name || m.symbol);
    }
    paintSymbols();
  }
  function pickIndustry(code) {
    openIndustryPicker(ctx, { tree: industryTree, selected, max: MAX_SYMBOLS, onAdd: addSymbols, initialCode: code });
  }

  bindSearch(
    ctx,
    live,
    "#cmp-search",
    "#cmp-suggest",
    (q) => `/api/instruments/search?q=${encodeURIComponent(q)}`,
    (body) => body.symbols.map((s) => ({ code: s.symbol, label: s.name, hint: s.symbol })),
    (code, label) => {
      if (!selected.includes(code) && selected.length >= MAX_SYMBOLS) {
        window.alert(tr("最多选择 {n} 个标的", "At most {n} symbols").replace("{n}", MAX_SYMBOLS));
        return;
      }
      if (!selected.includes(code)) selected.push(code);
      names.set(code, label || code);
      paintSymbols();
    },
    {
      extraItems: (q) => searchIndustries(industryTree, q).map(industryItemHtml).join(""),
      onIndustryPick: (code) => pickIndustry(code),
    },
  );

  document.getElementById("cmp-industry").addEventListener("click", () => pickIndustry());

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

  // --- metric trend chart (hover a metric cell) ------------------------------
  let trend = null; // { card, metric, mode, normalize, pinned, timer, anchor }

  function ensureTrendCard() {
    if (trend?.card) return trend.card;
    const card = document.createElement("div");
    card.className = "trend-card";
    trendCardEl = card;
    card.innerHTML = `
      <div class="trend-head">
        <span class="trend-title"></span>
        <span class="trend-caption muted"></span>
        <span class="trend-actions">
          <button type="button" class="trend-btn" data-act="pin">${tr("固定", "Pin")}</button>
          <button type="button" class="trend-btn" data-act="close" title="${tr("关闭", "Close")}">×</button>
        </span>
      </div>
      <div class="trend-tabs">
        <button type="button" class="trend-tab on" data-tab="value">${tr("值", "Value")}</button>
        <button type="button" class="trend-tab" data-tab="yoy">${tr("同比", "YoY")}</button>
        <button type="button" class="trend-tab" data-tab="qoq">${tr("环比", "QoQ")}</button>
      </div>
      <label class="trend-norm" id="trend-norm-wrap"><input type="checkbox" id="trend-norm" checked> ${tr("定基指数", "Index (base 100)")}</label>
      <div class="trend-note muted"></div>
      <div class="trend-chart"></div>`;
    document.body.appendChild(card);

    card.addEventListener("mouseenter", () => { if (trend) clearTimeout(trend.timer); });
    card.addEventListener("mouseleave", () => { if (trend && !trend.pinned) scheduleClose(); });
    card.querySelectorAll(".trend-tab").forEach((b) =>
      b.addEventListener("click", () => {
        trend.mode = b.dataset.tab;
        card.querySelectorAll(".trend-tab").forEach((x) => x.classList.toggle("on", x === b));
        document.getElementById("trend-norm-wrap").style.display = trend.mode === "value" ? "" : "none";
        paintTrend();
      }),
    );
    document.getElementById("trend-norm").addEventListener("change", (e) => {
      trend.normalize = e.target.checked;
      paintTrend();
    });
    card.querySelector('[data-act="close"]').addEventListener("click", closeTrend);
    card.querySelector('[data-act="pin"]').addEventListener("click", () => {
      trend.pinned = !trend.pinned;
      card.classList.toggle("pinned", trend.pinned);
      card.querySelector('[data-act="pin"]').textContent = trend.pinned
        ? tr("已固定", "Pinned")
        : tr("固定", "Pin");
    });
    return card;
  }

  function paintTrend() {
    if (!trend?.card || !lastResult) return;
    const card = trend.card;
    const { rows, symbols, names } = lastResult;
    const sample = rows.find((r) => r.metric === trend.metric);
    const unit = sample?.unit || "yuan";
    const label = sample?.label || trend.metric;
    const normalize = trend.normalize && trend.mode === "value";
    const built = buildTrendSeries(rows, symbols, names, trend.metric, trend.mode, normalize);
    card.querySelector(".trend-title").textContent = label;
    card.querySelector(".trend-caption").textContent =
      trend.mode === "value"
        ? normalize
          ? tr("定基指数，首期 = 100", "Index, base 100")
          : `${tr("单位", "Unit")}：${unitText(unit)}`
        : RATIO_LIKE_UNITS.has(unit)
          ? unit === "percent"
            ? tr("百分点差 pp", "pp change")
            : tr("差值", "absolute change")
          : tr("增速 %", "growth %");
    card.querySelector(".trend-note").textContent = built.note || "";
    valuationLine(card.querySelector(".trend-chart"), {
      series: built.series,
      yFmt: built.yFmt,
      height: 300,
    });
  }

  function positionTrend() {
    if (!trend?.card || !trend.anchor) return;
    const card = trend.card;
    const rect = trend.anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const W = 560;
    const H = 460;
    let left = rect.right + 8;
    if (left + W > vw - 8) left = Math.max(8, rect.left - W - 8);
    const top = Math.min(Math.max(8, rect.top), Math.max(8, vh - H - 8));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }

  function openTrend(anchor, metric) {
    const card = ensureTrendCard();
    trend = trend || { card, metric, mode: "value", normalize: true, pinned: false, timer: null, anchor: null };
    trend.metric = metric;
    trend.anchor = anchor;
    clearTimeout(trend.timer);
    card.style.display = "";
    card.querySelectorAll(".trend-tab").forEach((x) => x.classList.toggle("on", x.dataset.tab === trend.mode));
    document.getElementById("trend-norm-wrap").style.display = trend.mode === "value" ? "" : "none";
    document.getElementById("trend-norm").checked = trend.normalize;
    positionTrend();
    paintTrend();
  }

  function scheduleClose() {
    if (!trend) return;
    clearTimeout(trend.timer);
    trend.timer = setTimeout(closeTrend, 300);
  }

  function closeTrend() {
    if (!trend) return;
    clearTimeout(trend.timer);
    trend.pinned = false;
    trend.card.classList.remove("pinned");
    trend.card.style.display = "none";
    trend.card.querySelector('[data-act="pin"]').textContent = tr("固定", "Pin");
  }

  const trendHost = document.getElementById("cmp-results");
  trendHost.addEventListener("mouseover", (e) => {
    const cell = e.target.closest(".metric-cell");
    if (!cell || !lastResult) return;
    if (trend?.pinned) return;
    if (trend && trend.metric === cell.dataset.metric) { clearTimeout(trend.timer); return; }
    openTrend(cell, cell.dataset.metric);
  });
  trendHost.addEventListener("mouseout", (e) => {
    if (!e.target.closest(".metric-cell")) return;
    if (trend && !trend.pinned) scheduleClose();
  });

  // --- run -----------------------------------------------------------------
  document.getElementById("cmp-run").addEventListener("click", async () => {
    if (trend) closeTrend();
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
function bindSearch(ctx, live, inputSel, suggestSel, urlFor, mapItems, onPick, opts = {}) {
  const { extraItems, onIndustryPick } = opts;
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
        const extra = extraItems ? extraItems(q) : "";
        const stockHtml = items
          .map((it) => `<button type="button" class="suggest-item" data-code="${esc(it.code)}" data-label="${esc(it.label)}" data-unit="${esc(it.unit || "")}"><span>${esc(it.label)}</span> <code class="muted">${esc(it.hint || it.code)}</code></button>`)
          .join("");
        const empty = items.length || extra ? "" : `<div class="muted">${tr("无匹配", "No match")}</div>`;
        suggest.innerHTML = extra + stockHtml + empty;
      } catch (err) {
        if (live()) suggest.innerHTML = `<div class="err">${esc(err.message)}</div>`;
      }
    }, 250);
  });
  suggest.addEventListener("click", (e) => {
    const ind = e.target.closest("[data-industry]");
    if (ind && onIndustryPick) {
      onIndustryPick(ind.dataset.industry);
      input.value = "";
      suggest.innerHTML = "";
      return;
    }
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
          ? `<td class="metric-cell" rowspan="${span}" data-metric="${esc(metric)}">${esc(label)} <code class="muted">${esc(metric)}</code> <span class="muted">${unitText(unit)}</span><span class="trend-hint" title="${tr("查看趋势", "View trend")}">↗</span></td>`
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
