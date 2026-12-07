// Market heat: a composite temperature gauge with a contrarian position hint.
import { tr } from "./i18n.js";
import { temperatureBand, valuationLine } from "./charts.js";

let generation = 0;

const LEVEL = {
  overcooled: {
    label: tr("过冷", "Overcooled"),
    position: tr("8-10成仓", "80–100% invested"),
    advice: tr("逆向布局：市场恐慌是机会", "Contrarian: panic is an opportunity"),
  },
  cool: {
    label: tr("偏冷", "Cool"),
    position: tr("5-7成仓", "50–70% invested"),
    advice: tr("逐步加仓", "Accumulate gradually"),
  },
  neutral: {
    label: tr("中性", "Neutral"),
    position: tr("3-5成仓", "30–50% invested"),
    advice: tr("可攻可守", "Balanced"),
  },
  hot: {
    label: tr("偏热", "Hot"),
    position: tr("1-3成仓", "10–30% invested"),
    advice: tr("逢高减仓", "Trim into strength"),
  },
  overheated: {
    label: tr("过热", "Overheated"),
    position: tr("0-1成仓", "0–10% invested"),
    advice: tr("持现金为主", "Mostly cash"),
  },
};

const SUBS = [
  ["turnover_percentile", tr("成交额分位", "Turnover percentile")],
  ["margin_percentile", tr("融资余额分位", "Margin percentile")],
  ["valuation_percentile", tr("估值分位", "Valuation percentile")],
  ["breadth_percentile", tr("涨跌广度分位", "Breadth percentile")],
];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function closeHeat() {
  generation += 1;
}

export async function renderHeat(ctx) {
  const seq = ++generation;
  const live = () => seq === generation;

  ctx.setPage(
    `<section class="page-heading">
      <div class="heading-row"><h1>${tr("市场", "Market")}</h1></div>
      <p class="muted">${tr("综合估值、广度、成交额与融资的逆向温度计，仅供参考。", "A contrarian temperature gauge from valuation, breadth, turnover and margin. For reference only.")}</p>
    </section>
    <div id="heat-results"><p class="muted">${tr("查询中…", "Querying…")}</p></div>`,
    "heat",
  );

  try {
    const body = await ctx.api("/api/market-heat?days=1250");
    if (!live()) return;
    renderHeatResults(body);
  } catch (err) {
    if (live()) document.getElementById("heat-results").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

function renderHeatResults(body) {
  const host = document.getElementById("heat-results");
  if (!host) return;

  if (body.temperature == null) {
    host.innerHTML = `<p class="muted">${tr("数据不足，暂无法评估", "Insufficient data to assess")}</p>`;
    return;
  }

  const lv = LEVEL[body.level] || LEVEL.neutral;
  const stockPct = Math.round((body.stock_ratio || 0) * 100);
  const cashPct = 100 - stockPct;

  host.innerHTML = `
    <section class="surface-panel compare-panel heat-card">
      <div class="heat-temp">${body.temperature}<span class="muted">/100</span></div>
      <div class="heat-level heat-${esc(body.level)}">${esc(lv.label)}</div>
      <p class="heat-advice">${tr("建议", "Suggestion")}：${esc(lv.position)} · ${stockPct}% ${tr("股", "stock")} / ${cashPct}% ${tr("现金", "cash")} · ${esc(lv.advice)}</p>
      <p class="muted">${tr("截至", "As of")} ${esc(body.as_of)}</p>
    </section>
    <section class="surface-panel compare-panel">
      <h2>${tr("市场温度", "Market temperature")}</h2>
      <div id="heat-temp-chart" class="chart-host"></div>
    </section>
    ${SUBS.map(
      ([key, title]) => `<section class="surface-panel compare-panel"><h2>${esc(title)}</h2><div class="chart-host" data-sub="${key}"></div></section>`,
    ).join("")}
    <p class="muted">${tr("本页为数据展示，不构成投资建议。", "For reference only, not investment advice.")}</p>`;

  temperatureBand(document.getElementById("heat-temp-chart"), {
    series: [{ name: tr("温度", "Temperature"), data: body.series.temperature || [] }],
  });

  for (const [key] of SUBS) {
    const el = document.querySelector(`[data-sub="${key}"]`);
    if (!el) continue;
    const data = body.series[key] || [];
    if (!data.length) {
      el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
      continue;
    }
    valuationLine(el, { series: [{ name: SUBS.find(([k]) => k === key)[1], data }], yFmt: (v) => `${v}` });
  }
}
