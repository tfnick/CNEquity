// Commodities: pick one or several from the full list, see price + MAs + trend.
import { tr } from "./i18n.js";
import { valuationLine } from "./charts.js";

let generation = 0;

const RANGES = [
  ["250", tr("过去 1 年", "1 year")],
  ["750", tr("过去 3 年", "3 years")],
  ["1250", tr("过去 5 年", "5 years")],
  ["2500", tr("过去 10 年", "10 years")],
];

const TREND = {
  up: { label: tr("上行", "Uptrend"), cls: "trend-up" },
  down: { label: tr("下行", "Downtrend"), cls: "trend-down" },
  sideways: { label: tr("震荡", "Sideways"), cls: "trend-sideways" },
};

const EXCH = { SHF: "上期所", INE: "能源中心", DCE: "大商所", CZC: "郑商所", GFE: "广期所", CMX: "COMEX" };

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(2)}%`);

export function closeCommodity() {
  generation += 1;
}

export async function renderCommodity(ctx) {
  const seq = ++generation;
  const live = () => seq === generation;

  ctx.setPage(
    `<section class="page-heading">
      <div class="heading-row"><h1>${tr("大宗", "Commodities")}</h1></div>
      <p class="muted">${tr("点选一个或多个品种，查看价格、均线与上行/下行趋势。", "Pick one or more commodities to see price, MAs and their trend.")}</p>
    </section>
    <section class="surface-panel compare-panel">
      <div class="field">
        <label>${tr("品种", "Commodities")}</label>
        <div class="symbol-search">
          <input id="cmd-filter" type="text" placeholder="${tr("筛选名称或代码（可选）", "Filter by name or code (optional)")}" autocomplete="off" />
        </div>
        <div id="cmd-groups" class="commodity-groups"></div>
      </div>
      <div class="field field-row">
        <label>${tr("时间", "Range")}</label>
        <div class="radio-row">${RANGES.map(([k, label], i) => `<label><input type="radio" name="cmd-range" value="${k}"${i === 2 ? " checked" : ""}> ${label}</label>`).join("")}</div>
      </div>
      <div class="field-actions">
        <button type="button" class="button button-primary" id="cmd-run">${tr("查询", "Show")}</button>
      </div>
    </section>
    <div id="cmd-results"></div>`,
    "commodity",
  );

  const selected = new Set();

  let commodities = [];
  try {
    commodities = (await ctx.api("/api/commodities")).commodities || [];
  } catch (err) {
    if (live()) showResults(`<p class="err">${esc(err.message)}</p>`);
    return;
  }
  if (!live()) return;

  renderGroups(commodities);

  // --- filter + multi-select (delegated) ------------------------------------
  document.getElementById("cmd-filter").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll("#cmd-groups .chip-btn").forEach((btn) => {
      const name = (btn.dataset.name || "").toLowerCase();
      const symbol = (btn.dataset.symbol || "").toLowerCase();
      btn.style.display = !q || name.includes(q) || symbol.includes(q) ? "" : "none";
    });
  });
  document.getElementById("cmd-groups").addEventListener("click", (e) => {
    const btn = e.target.closest(".chip-btn");
    if (!btn) return;
    const symbol = btn.dataset.symbol;
    if (selected.has(symbol)) {
      selected.delete(symbol);
      btn.classList.remove("selected");
    } else {
      selected.add(symbol);
      btn.classList.add("selected");
    }
  });

  document.getElementById("cmd-run").addEventListener("click", async () => {
    const symbols = [...selected];
    if (!symbols.length) { showResults(`<p class="err">${tr("请先选择品种", "Pick at least one commodity")}</p>`); return; }
    const days = document.querySelector('input[name="cmd-range"]:checked')?.value || "1250";
    showResults(`<p class="muted">${tr("查询中…", "Querying…")}</p>`);
    try {
      const results = [];
      for (const symbol of symbols) {
        const body = await ctx.api(`/api/commodity?symbol=${encodeURIComponent(symbol)}&days=${days}`);
        results.push(body);
      }
      if (!live()) return;
      renderResults(results);
    } catch (err) {
      if (live()) showResults(`<p class="err">${esc(err.message)}</p>`);
    }
  });
}

function showResults(html) {
  const host = document.getElementById("cmd-results");
  if (host) host.innerHTML = html;
}

function renderGroups(commodities) {
  const host = document.getElementById("cmd-groups");
  const groups = {};
  for (const c of commodities) (groups[c.exchange] ||= []).push(c);
  host.innerHTML = Object.keys(groups)
    .map(
      (exch) => `<div class="commodity-group"><strong>${esc(EXCH[exch] || exch)}</strong><div class="commodity-chips">${groups[exch]
        .map((c) => `<button type="button" class="chip-btn" data-symbol="${esc(c.symbol)}" data-name="${esc(c.name)}">${esc(c.name)}</button>`)
        .join("")}</div></div>`,
    )
    .join("");
}

function renderResults(results) {
  const panels = results.map((body) => {
    if (body.note || !body.close) {
      return `<section class="surface-panel compare-panel"><h2>${esc(body.symbol)}</h2><p class="muted">${tr("无数据（可能尚未回填）", "No data (not backfilled yet)")}</p></section>`;
    }
    const td = TREND[body.trend] || TREND.sideways;
    return `<section class="surface-panel compare-panel">
      <div class="heading-row">
        <h2>${esc(body.name)} <code class="muted">${esc(body.symbol)}</code></h2>
        <span class="trend-badge ${td.cls}">${esc(td.label)}</span>
      </div>
      <p class="muted">${body.close} · ${tr("分位", "Pctl")} ${body.percentile}% · ${tr("近20日", "20d")} ${pct(body.chg_20d)} · ${tr("近60日", "60d")} ${pct(body.chg_60d)} · ${tr("截至", "As of")} ${esc(body.as_of)}</p>
      <div class="chart-host" data-chart="${esc(body.symbol)}"></div>
    </section>`;
  });
  showResults(`<div id="cmd-charts">${panels.join("")}</div><p class="muted">${tr("本页为数据展示，不构成投资建议。", "For reference only, not investment advice.")}</p>`);

  for (const body of results) {
    if (body.note || !body.close) continue;
    const el = document.querySelector(`[data-chart="${CSS.escape(body.symbol)}"]`);
    if (!el) continue;
    valuationLine(el, {
      series: [
        { name: esc(body.name || body.symbol), data: body.series.close || [] },
        { name: "MA20", data: body.series.ma20 || [] },
        { name: "MA60", data: body.series.ma60 || [] },
      ],
    });
  }
}
