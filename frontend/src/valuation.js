// Valuation compare: pick symbols, then line-chart PE/PB/PS/market-cap/volume
// and bar-chart the upcoming share unlocks.
import { tr } from "./i18n.js";
import { unlockBar, valuationLine } from "./charts.js";
import { renderDiagnosis } from "./diagnosis.js";
import { loadIndustryTree, searchIndustries, industryItemHtml, openIndustryPicker, closeIndustryPicker } from "./industryPicker.js";

let generation = 0;

const RANGES = [
  ["3", tr("过去 3 年", "3 years")],
  ["5", tr("过去 5 年", "5 years")],
  ["10", tr("过去 10 年", "10 years")],
];

const yiyi = (v) => `${(v / 1e8).toFixed(1)}亿`;
const pct = (v) => `${(v * 100).toFixed(2)}%`;
const holders = (v) => (v >= 1e4 ? `${(v / 1e4).toFixed(1)}万户` : String(v));
const vol = (v) => (v >= 1e8 ? `${(v / 1e8).toFixed(2)}亿股` : v >= 1e4 ? `${(v / 1e4).toFixed(1)}万股` : `${v}股`);

// One line chart each: `key` names the row field, `source` the response array,
// `date` the x-axis column.
const LINES = [
  { key: "pe_ttm", title: tr("市盈率 PE-TTM", "PE (TTM)"), yFmt: null, source: "valuation", date: "trade_date" },
  { key: "pb", title: tr("市净率 PB", "PB"), yFmt: null, source: "valuation", date: "trade_date" },
  { key: "ps_ttm", title: tr("市销率 PS-TTM", "PS (TTM)"), yFmt: null, source: "valuation", date: "trade_date" },
  { key: "pe_dynamic", title: tr("动态市盈率", "PE (dynamic)"), yFmt: null, source: "valuation", date: "trade_date" },
  { key: "total_mv", title: tr("总市值", "Market cap"), yFmt: yiyi, source: "valuation", date: "trade_date" },
  { key: "float_mv", title: tr("流通市值", "Float cap"), yFmt: yiyi, source: "valuation", date: "trade_date" },
  { key: "volume", title: tr("成交量", "Volume"), yFmt: vol, source: "volume", date: "trade_date" },
  { key: "holder_count", title: tr("股东户数", "Shareholders"), yFmt: holders, source: "shareholders", date: "count_date" },
  { key: "dividend_yield", title: tr("股息率 (TTM)", "Dividend yield (TTM)"), yFmt: pct, source: "dividend_yield", date: "trade_date" },
];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function closeValuation() {
  generation += 1;
  closeIndustryPicker();
}

export async function renderValuation(ctx) {
  const seq = ++generation;
  const live = () => seq === generation;

  ctx.setPage(
    `<section class="page-heading">
      <div class="heading-row"><h1>${tr("估值", "Valuation")}</h1></div>
      <p class="muted">${tr("对比多个标的的估值与成交量走势，或对单个标的做财务异常诊断。", "Compare valuation and volume across symbols, or run a financial-anomaly diagnosis on one symbol.")}</p>
    </section>
    <nav class="tabs" aria-label="${tr("估值与诊断标签页", "Valuation tabs")}">
      <button type="button" class="tab on" data-valtab="valuation">${tr("估值", "Valuation")}</button>
      <button type="button" class="tab" data-valtab="diagnosis">${tr("诊断", "Diagnosis")}</button>
    </nav>
    <div id="val-tab-valuation">
      <section class="surface-panel compare-panel">
        <div class="field">
          <label>${tr("标的", "Symbols")}</label>
          <div class="chip-row" id="val-symbols"><span class="muted">${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code, e.g. 600519")}</span></div>
          <div class="symbol-search">
            <input id="val-search" type="text" placeholder="${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code, e.g. 600519")}" autocomplete="off" />
            <button type="button" class="industry-btn" id="val-industry">${tr("按行业选", "By sector")}</button>
            <div id="val-suggest" class="suggest"></div>
          </div>
        </div>
        <div class="field field-row">
          <label>${tr("时间", "Range")}</label>
          <div class="radio-row">${RANGES.map(([k, label], i) => `<label><input type="radio" name="val-range" value="${k}"${i === 1 ? " checked" : ""}> ${label}</label>`).join("")}</div>
        </div>
        <div class="field-actions">
          <button type="button" class="button button-primary" id="val-run">${tr("估值", "Show")}</button>
        </div>
      </section>
      <div id="val-results"></div>
    </div>
    <div id="val-tab-diagnosis" hidden></div>`,
    "valuation",
  );

  const valuationHost = document.getElementById("val-tab-valuation");
  const diagnosisHost = document.getElementById("val-tab-diagnosis");
  let diagnosisRendered = false;
  document.querySelectorAll("[data-valtab]").forEach((tab) => {
    tab.addEventListener("click", async () => {
      if (!live()) return;
      document.querySelectorAll("[data-valtab]").forEach((t) => t.classList.toggle("on", t === tab));
      const showDiag = tab.dataset.valtab === "diagnosis";
      valuationHost.hidden = showDiag;
      diagnosisHost.hidden = !showDiag;
      if (showDiag && !diagnosisRendered) {
        diagnosisRendered = true;
        await renderDiagnosis(ctx, diagnosisHost, live);
      }
    });
  });

  const selected = [];
  const names = new Map();

  let industryTree = [];
  try {
    industryTree = await loadIndustryTree(ctx);
  } catch {
    industryTree = [];
  }
  if (!live()) return;

  // Symbols carried over from the compare page's 估值 link.
  const carried = (new URLSearchParams(location.hash.split("?")[1] || "").get("symbols") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const code of carried) {
    if (!selected.includes(code)) selected.push(code);
    names.set(code, code);
  }

  let paintSymbols = () => {};
  function addSymbols(members) {
    for (const m of members) {
      if (selected.includes(m.symbol)) continue;
      if (selected.length >= 10) {
        window.alert(tr("最多选择 {n} 个标的", "At most {n} symbols").replace("{n}", 10));
        return;
      }
      selected.push(m.symbol);
      names.set(m.symbol, m.name || m.symbol);
    }
    paintSymbols();
  }
  function pickIndustry(code) {
    openIndustryPicker(ctx, { tree: industryTree, selected, max: 10, onAdd: addSymbols, initialCode: code });
  }
  paintSymbols = bindSymbolSearch(ctx, live, selected, names, { industryTree, onIndustryPick: pickIndustry });
  document.getElementById("val-industry").addEventListener("click", () => pickIndustry());

  // Resolve carried codes to display names (best-effort; code stays if unresolved).
  for (const code of carried) {
    try {
      const body = await ctx.api(`/api/instruments/search?q=${encodeURIComponent(code)}`);
      const hit = (body.symbols || []).find((s) => s.symbol === code);
      if (hit && live()) names.set(code, hit.name);
    } catch {
      /* keep the code as its label */
    }
  }
  if (live()) paintSymbols();

  document.getElementById("val-run").addEventListener("click", async () => {
    if (!selected.length) { showResults(`<p class="err">${tr("请先选择标的", "Pick at least one symbol")}</p>`); return; }
    const range = document.querySelector('input[name="val-range"]:checked')?.value || "5";
    const start = `${new Date().getFullYear() - (Number(range) - 1)}-01-01`;
    const params = new URLSearchParams({ symbols: selected.join(","), start });
    showResults(`<p class="muted">${tr("查询中…", "Querying…")}</p>`);
    try {
      const body = await ctx.api(`/api/valuation?${params}`);
      if (!live()) return;
      renderResults(body, selected, names, ctx.dataTable);
    } catch (err) {
      if (live()) showResults(`<p class="err">${esc(err.message)}</p>`);
    }
  });
}

function showResults(html) {
  const host = document.getElementById("val-results");
  if (host) host.innerHTML = html;
}

function bindSymbolSearch(ctx, live, selected, names, { industryTree, onIndustryPick } = {}) {
  const input = document.getElementById("val-search");
  const suggest = document.getElementById("val-suggest");
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { suggest.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      const mySeq = generation;
      try {
        const body = await ctx.api(`/api/instruments/search?q=${encodeURIComponent(q)}`);
        if (!live() || generation !== mySeq || input.value.trim() !== q) return;
        const extra = industryTree ? searchIndustries(industryTree, q).map(industryItemHtml).join("") : "";
        const stockHtml = body.symbols
          .map((s) => `<button type="button" class="suggest-item" data-symbol="${esc(s.symbol)}" data-name="${esc(s.name)}"><span>${esc(s.name)}</span> <code class="muted">${esc(s.symbol)}</code></button>`)
          .join("");
        const empty = body.symbols.length || extra ? "" : `<div class="muted">${tr("无匹配", "No match")}</div>`;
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
    const item = e.target.closest("[data-symbol]");
    if (!item) return;
    addSymbol(item.dataset.symbol, item.dataset.name);
    input.value = "";
    suggest.innerHTML = "";
  });

  function addSymbol(symbol, name) {
    if (!selected.includes(symbol)) selected.push(symbol);
    names.set(symbol, name || symbol);
    paintSymbols();
  }
  function paintSymbols() {
    document.getElementById("val-symbols").innerHTML = selected.length
      ? selected.map((s) => `<span class="chip">${esc(names.get(s) || s)} <button type="button" data-remove="${esc(s)}">×</button></span>`).join("")
      : `<span class="muted">${tr("尚未选择标的", "No symbols yet")}</span>`;
    document.querySelectorAll("#val-symbols [data-remove]").forEach((b) => b.addEventListener("click", () => removeSymbol(b.dataset.remove)));
  }
  function removeSymbol(symbol) {
    const i = selected.indexOf(symbol);
    if (i >= 0) selected.splice(i, 1);
    paintSymbols();
  }
  paintSymbols();
  return paintSymbols;
}

function renderResults(body, symbols, names, dataTable) {
  const unlockRows = body.unlock || [];

  const panels = LINES.map((line) => {
    return `<section class="surface-panel compare-panel">
      <h2>${esc(line.title)}</h2>
      <div class="chart-host" data-line="${line.key}"></div>
    </section>`;
  }).join("");

  const unlockPanel = `<section class="surface-panel compare-panel">
    <h2>${tr("未来解禁", "Upcoming unlocks")}</h2>
    <div class="chart-host" id="val-unlock"></div>
    ${unlockTable(unlockRows, names, dataTable)}
  </section>`;

  showResults(`<div id="val-charts">${panels}${unlockPanel}</div>`);

  for (const line of LINES) {
    const rows = body[line.source] || [];
    const el = document.querySelector(`[data-line="${line.key}"]`);
    if (!el) continue;
    const series = symbols.map((sym) => ({
      name: names.get(sym) || sym,
      data: rows.filter((r) => r.symbol === sym).map((r) => [r[line.date], r[line.key]]),
    }));
    if (!series.some((s) => s.data.length)) {
      el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
      continue;
    }
    valuationLine(el, { series, yFmt: line.yFmt || undefined });
  }

  const unlockEl = document.getElementById("val-unlock");
  if (unlockEl) {
    if (!unlockRows.length) {
      unlockEl.innerHTML = `<p class="muted">${tr("无未来解禁事件", "No upcoming unlocks")}</p>`;
    } else {
      unlockBar(unlockEl, { rows: unlockRows, names });
    }
  }
}

function unlockTable(rows, names, dataTable) {
  const sorted = [...rows].sort((a, b) => String(a.unlock_date).localeCompare(String(b.unlock_date)));
  const cols = [
    tr("解禁日", "Date"),
    tr("标的", "Symbol"),
    { h: tr("解禁股数(亿股)", "Shares (亿)"), n: true },
    { h: tr("占总股本", "% of total"), n: true },
    tr("类型", "Type"),
  ];
  const body = sorted.map((r) => `<tr>
    <td>${esc(r.unlock_date)}</td>
    <td>${esc(names.get(r.symbol) || r.symbol)} <code class="muted">${esc(r.symbol)}</code></td>
    <td class="n">${(r.unlock_shares / 1e8).toFixed(2)}</td>
    <td class="n">${(r.unlock_ratio * 100).toFixed(2)}%</td>
    <td>${esc(r.unlock_type || "")}</td>
  </tr>`);
  return `<h3>${tr("解禁明细", "Unlock details")}</h3>${dataTable(cols, body, tr("无", "None"))}`;
}
