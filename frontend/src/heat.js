// Market heat: a composite temperature gauge with a contrarian position hint.
import { tr } from "./i18n.js";
import { temperatureBand, valuationLine, dualAxisLine, rankedBar } from "./charts.js";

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
  ["volume_percentile", tr("成交量分位", "Volume percentile")],
  ["margin_percentile", tr("融资余额分位", "Margin percentile")],
  ["valuation_percentile", tr("估值分位", "Valuation percentile")],
  ["breadth_percentile", tr("涨跌广度分位", "Breadth percentile")],
];

//: One-line meaning for each sub-indicator, shown in the "?" hover tooltip.
const SUB_HELP = {
  volume_percentile: tr(
    "全市场当日成交量的历史分位（0-100）。分位越高，代表近期成交量越接近历史高位。",
    "Historical percentile of the market's daily volume (0-100). Higher means turnover is closer to its historical peak.",
  ),
  margin_percentile: tr(
    "全市场融资余额的历史分位（0-100）。融资余额反映杠杆资金规模；分位越高，代表杠杆资金越拥挤。",
    "Historical percentile of total margin balance (0-100). Higher means leveraged funds are more crowded.",
  ),
  valuation_percentile: tr(
    "全市场 PE(TTM) 中位数的历史分位（0-100）。分位越高，代表市场整体估值越贵。",
    "Historical percentile of the market-wide median PE (TTM) (0-100). Higher means the market is more expensive.",
  ),
  breadth_percentile: tr(
    "当日上涨家数占比的历史分位（0-100）。分位越高，代表普涨面越广、市场情绪越高涨。",
    "Historical percentile of the share of stocks that rose (0-100). Higher means broader rallies and hotter sentiment.",
  ),
};

const helpMark = (key) => {
  const text = SUB_HELP[key];
  if (!text) return "";
  return `<span class="help" tabindex="0"><span class="help-mark" aria-hidden="true">?</span><span class="help-pop" role="tooltip">${esc(text)}</span></span>`;
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const money = (v) => (v == null ? "-" : v >= 1e12 ? `${(v / 1e12).toFixed(2)}万亿` : v >= 1e8 ? `${(v / 1e8).toFixed(0)}亿` : `${v}`);
const vol = (v) => (v == null ? "-" : v >= 1e12 ? `${(v / 1e12).toFixed(2)}万亿股` : v >= 1e8 ? `${(v / 1e8).toFixed(0)}亿股` : `${v}股`);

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
    const [body, sectors] = await Promise.all([
      ctx.api("/api/market-heat?days=1250"),
      ctx.api("/api/sector-turnover?limit=20"),
    ]);
    if (!live()) return;
    renderHeatResults(body, sectors);
  } catch (err) {
    if (live()) document.getElementById("heat-results").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

function renderHeatResults(body, sectors) {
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
    <nav class="tabs" aria-label="${tr("市场页签", "Market tabs")}">
      <button type="button" class="tab on" data-heattab="market">${tr("市场", "Market")}</button>
      <button type="button" class="tab" data-heattab="sector">${tr("板块", "Sector")}</button>
    </nav>
    <div id="heat-tab-market">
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
        ([key, title]) => `<section class="surface-panel compare-panel"><h2>${esc(title)}${helpMark(key)}</h2><div class="chart-host" data-sub="${key}"></div></section>`,
      ).join("")}
    </div>
    <div id="heat-tab-sector" hidden>
      <section class="surface-panel compare-panel">
        <h2>${tr("板块成交额（行业 Top 20）", "Sector turnover (industry top 20)")}</h2>
        ${sectors?.as_of ? `<p class="muted">${tr("截至", "As of")} ${esc(sectors.as_of)}</p>` : ""}
        <div id="sector-chart" class="chart-host"></div>
      </section>
    </div>
    <p class="muted">${tr("本页为数据展示，不构成投资建议。", "For reference only, not investment advice.")}</p>`;

  const renderSectorChart = () => {
    const sectorEl = document.getElementById("sector-chart");
    if (!sectorEl) return;
    const rows = (sectors?.rows || []).map((r) => ({
      name: r.sector_name,
      value: r.amount,
      extra: r.change_pct != null ? `${tr("涨跌幅", "Change")} ${r.change_pct.toFixed(2)}%` : "",
    }));
    if (rows.length) {
      rankedBar(sectorEl, { rows, yFmt: money });
    } else {
      sectorEl.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
    }
  };

  document.querySelectorAll("[data-heattab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll("[data-heattab]").forEach((t) => t.classList.toggle("on", t === tab));
      const showSector = tab.dataset.heattab === "sector";
      document.getElementById("heat-tab-market").hidden = showSector;
      document.getElementById("heat-tab-sector").hidden = !showSector;
      if (showSector) renderSectorChart();
    });
  });

  temperatureBand(document.getElementById("heat-temp-chart"), {
    series: [{ name: tr("温度", "Temperature"), data: body.series.temperature || [] }],
  });

  for (const [key] of SUBS) {
    const el = document.querySelector(`[data-sub="${key}"]`);
    if (!el) continue;
    const data = body.series[key] || [];
    if (key === "margin_percentile") {
      const value = body.series.margin_value || [];
      if (!data.length && !value.length) {
        el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
        continue;
      }
      dualAxisLine(el, {
        left: { name: tr("融资余额分位", "Margin percentile"), data },
        right: { name: tr("融资余额", "Margin balance"), data: value },
        yFmtLeft: (v) => `${v}`,
        yFmtRight: money,
      });
      continue;
    }
    if (key === "volume_percentile") {
      const value = body.series.volume_value || [];
      if (!data.length && !value.length) {
        el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
        continue;
      }
      dualAxisLine(el, {
        left: { name: tr("成交量分位", "Volume percentile"), data },
        right: { name: tr("成交量", "Volume"), data: value },
        yFmtLeft: (v) => `${v}`,
        yFmtRight: vol,
      });
      continue;
    }
    if (key === "valuation_percentile") {
      const value = body.series.valuation_value || [];
      if (!data.length && !value.length) {
        el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
        continue;
      }
      dualAxisLine(el, {
        left: { name: tr("估值分位", "Valuation percentile"), data },
        right: { name: tr("PE中位数", "PE median"), data: value },
        yFmtLeft: (v) => `${v}`,
        yFmtRight: (v) => v.toFixed(1),
      });
      continue;
    }
    if (!data.length) {
      el.innerHTML = `<p class="muted">${tr("该区间无数据", "No data for this range")}</p>`;
      continue;
    }
    const yFmt = (v) => `${v}`;
    valuationLine(el, { series: [{ name: SUBS.find(([k]) => k === key)[1], data }], yFmt });
  }
}
