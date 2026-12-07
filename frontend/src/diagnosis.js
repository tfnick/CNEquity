// Financial-anomaly diagnosis: pick one symbol (+ optional peers) and show a
// risk score, red-flag signals grouped by dimension, and 5-year item trends.
// Output is deliberately neutral — signals and a score, never a verdict.
import { tr } from "./i18n.js";
import { valuationLine } from "./charts.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const RISK_META = {
  low: [tr("低", "Low"), "fresh"],
  medium: [tr("中", "Medium"), "stale"],
  medium_high: [tr("中高", "Medium-high"), "stale"],
  high: [tr("高", "High"), "error"],
};
const SIG_META = {
  normal: [tr("正常", "Normal"), "empty"],
  watch: [tr("关注", "Watch"), "stale"],
  abnormal: [tr("异常", "Abnormal"), "error"],
};

const yiyi = (v) => (v == null ? "-" : `${(v / 1e8).toFixed(1)}亿`);

export async function renderDiagnosis(ctx, host, live) {
  host.innerHTML = `
    <section class="surface-panel compare-panel">
      <div class="field">
        <label>${tr("标的", "Symbol")}</label>
        <div class="chip-row" id="diag-target"><span class="muted">${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code")}</span></div>
        <div class="symbol-search">
          <input id="diag-search" type="text" placeholder="${tr("搜索名称或代码，如 茅台 / 600519", "Search name or code")}" autocomplete="off" />
          <div id="diag-suggest" class="suggest"></div>
        </div>
      </div>
      <div class="field">
        <label>${tr("同业对比标的（可选）", "Peers (optional)")}</label>
        <div class="chip-row" id="diag-peers"><span class="muted">${tr("可输入同行业标的用于相对信号对比", "Optional peer symbols for relative signals")}</span></div>
        <div class="symbol-search">
          <input id="diag-peer-search" type="text" placeholder="${tr("搜索同业标的", "Search peers")}" autocomplete="off" />
          <div id="diag-peer-suggest" class="suggest"></div>
        </div>
      </div>
      <div class="field-actions">
        <button type="button" class="button button-primary" id="diag-run">${tr("诊断", "Diagnose")}</button>
      </div>
    </section>
    <div id="diag-results"></div>
    <p class="muted" style="margin-top:12px">${tr("财务异常信号仅供参考，不构成对公司的任何定性结论。", "These signals are for reference only and do not constitute any verdict about the company.")}</p>`;

  const target = { symbol: null, name: null };
  const peers = [];

  function paintTarget() {
    const el = document.getElementById("diag-target");
    if (!el) return;
    el.innerHTML = target.symbol
      ? `<span class="chip">${esc(target.name || target.symbol)} <button type="button" data-clear-target>×</button></span>`
      : `<span class="muted">${tr("尚未选择标的", "No symbol yet")}</span>`;
    el.querySelector("[data-clear-target]")?.addEventListener("click", () => {
      target.symbol = null;
      target.name = null;
      paintTarget();
    });
  }
  function paintPeers() {
    const el = document.getElementById("diag-peers");
    if (!el) return;
    el.innerHTML = peers.length
      ? peers.map((p) => `<span class="chip">${esc(p.name || p.symbol)} <button type="button" data-remove-peer="${esc(p.symbol)}">×</button></span>`).join("")
      : `<span class="muted">${tr("可输入同行业标的用于相对信号对比", "Optional peer symbols for relative signals")}</span>`;
    el.querySelectorAll("[data-remove-peer]").forEach((b) => b.addEventListener("click", () => {
      const i = peers.findIndex((p) => p.symbol === b.dataset.removePeer);
      if (i >= 0) peers.splice(i, 1);
      paintPeers();
    }));
  }

  bindSearch(ctx, live, "diag-search", "diag-suggest", (symbol, name) => {
    target.symbol = symbol;
    target.name = name;
    paintTarget();
  });
  bindSearch(ctx, live, "diag-peer-search", "diag-peer-suggest", (symbol, name) => {
    if (!peers.some((p) => p.symbol === symbol)) peers.push({ symbol, name });
    paintPeers();
  });

  document.getElementById("diag-run").addEventListener("click", async () => {
    const results = document.getElementById("diag-results");
    if (!target.symbol) {
      if (results) results.innerHTML = `<p class="err">${tr("请先选择标的", "Pick a symbol first")}</p>`;
      return;
    }
    const params = new URLSearchParams({ symbol: target.symbol });
    if (peers.length) params.set("peers", peers.map((p) => p.symbol).join(","));
    if (results) results.innerHTML = `<p class="muted">${tr("诊断中…", "Diagnosing…")}</p>`;
    try {
      const body = await ctx.api(`/api/financial-diagnosis?${params}`);
      if (!live()) return;
      paintResults(body);
    } catch (err) {
      if (live() && results) results.innerHTML = `<p class="err">${esc(err.message)}</p>`;
    }
  });
}

function bindSearch(ctx, live, inputId, suggestId, onPick) {
  const input = document.getElementById(inputId);
  const suggest = document.getElementById(suggestId);
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { suggest.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      try {
        const body = await ctx.api(`/api/instruments/search?q=${encodeURIComponent(q)}`);
        if (!live() || input.value.trim() !== q) return;
        suggest.innerHTML = body.symbols.length
          ? body.symbols.map((s) => `<button type="button" class="suggest-item" data-symbol="${esc(s.symbol)}" data-name="${esc(s.name)}"><span>${esc(s.name)}</span> <code class="muted">${esc(s.symbol)}</code></button>`).join("")
          : `<div class="muted">${tr("无匹配", "No match")}</div>`;
      } catch (err) {
        if (live()) suggest.innerHTML = `<div class="err">${esc(err.message)}</div>`;
      }
    }, 250);
  });
  suggest.addEventListener("click", (e) => {
    const item = e.target.closest("[data-symbol]");
    if (!item) return;
    onPick(item.dataset.symbol, item.dataset.name);
    input.value = "";
    suggest.innerHTML = "";
  });
}

function paintResults(body) {
  const el = document.getElementById("diag-results");
  if (!el) return;

  const [levelLabel, levelTone] = RISK_META[body.risk_level] || [body.risk_level || "-", "empty"];
  const score = body.risk_score == null ? "-" : body.risk_score;
  const name = body.name ? ` <span class="muted">${esc(body.name)}</span>` : "";
  const period = body.report_period ? ` · ${esc(body.report_period)}` : "";
  const bands = [
    ["0-20", tr("低 · 未发现显著异常", "Low · no significant anomaly")],
    ["20-40", tr("中 · 个别信号关注", "Medium · some signals to watch")],
    ["40-60", tr("中高 · 多项异常，建议核实", "Medium-high · multiple anomalies, verify")],
    ["60-100", tr("高 · 多项强异常，重点排雷", "High · multiple strong anomalies")],
  ]
    .map(([range, label]) => `<li><span class="band">${range}</span><span>${esc(label)}</span></li>`)
    .join("");

  const groups = (body.groups || []).map((g) => `
    <section class="surface-panel compare-panel">
      <h2>${tr("维度提示", "Dimension note")} · ${esc(g.name)}</h2>
      <p class="${g.abnormal >= 2 ? "err" : "muted"}">${esc(g.note)}</p>
      ${g.signals.length ? `<p class="muted">${g.signals.map(esc).join("、")}</p>` : ""}
    </section>`).join("");

  const rows = (body.signals || []).map((s) => {
    const [sigLabel, sigTone] = SIG_META[s.level] || [s.level || "-", "empty"];
    return `<tr>
      <td>${esc(s.name)}</td>
      <td>${esc(s.dimension || "")}</td>
      <td><span class="status-pill status-pill-${sigTone}"><span class="dot"></span>${esc(sigLabel)}</span></td>
      <td>${esc(s.summary || "")}</td>
    </tr>`;
  }).join("");

  el.innerHTML = `
    <section class="surface-panel compare-panel">
      <h2>${tr("风险评分", "Risk score")}</h2>
      <div class="metric-grid">
        <article class="metric-card">
          <div class="metric-label">${tr("风险评分", "Risk score")}
            <span class="help" tabindex="0"><span class="help-mark" aria-hidden="true">?</span><span class="help-pop" role="tooltip"><b>${tr("风险评分区间", "Risk score bands")}</b><ul>${bands}</ul></span></span>
          </div>
          <div class="metric-value">${score}</div>
          <div class="metric-note"><span class="status-pill status-pill-${levelTone}"><span class="dot"></span>${esc(levelLabel)}</span>${period}${name}</div>
        </article>
      </div>
    </section>
    ${groups}
    <section class="surface-panel compare-panel">
      <h2>${tr("信号清单", "Signals")}</h2>
      <div class="scroll"><table><thead><tr><th>${tr("信号", "Signal")}</th><th>${tr("维度", "Dimension")}</th><th>${tr("判定", "Verdict")}</th><th>${tr("依据", "Evidence")}</th></tr></thead><tbody>${rows}</tbody></table></div>
    </section>
    <section class="surface-panel compare-panel">
      <h2>${tr("关键科目趋势", "Key item trends")}</h2>
      <div class="chart-host" id="diag-trend-deposit"></div>
      <div class="chart-host" id="diag-trend-cashflow"></div>
    </section>`;

  paintTrends(body.trends || {});
}

function paintTrends(trends) {
  const depositEl = document.getElementById("diag-trend-deposit");
  const cfEl = document.getElementById("diag-trend-cashflow");

  if (depositEl) {
    const series = [
      { name: tr("货币资金", "Monetary funds"), data: (trends.monetary_funds || []).map(([p, v]) => [p, v]) },
      { name: tr("有息负债", "Interest debt"), data: (trends.interest_debt || []).map(([p, v]) => [p, v]) },
    ];
    if (series.some((s) => s.data.some(([, v]) => v != null))) valuationLine(depositEl, { series, yFmt: yiyi });
    else depositEl.innerHTML = `<p class="muted">${tr("无数据", "No data")}</p>`;
  }
  if (cfEl) {
    const series = [
      { name: tr("经营现金流", "Operating CF"), data: (trends.net_cash_operate || []).map(([p, v]) => [p, v]) },
      { name: tr("净利润", "Net profit"), data: (trends.net_profit || []).map(([p, v]) => [p, v]) },
    ];
    if (series.some((s) => s.data.some(([, v]) => v != null))) valuationLine(cfEl, { series, yFmt: yiyi });
    else cfEl.innerHTML = `<p class="muted">${tr("无数据", "No data")}</p>`;
  }
}
