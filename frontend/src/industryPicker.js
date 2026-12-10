// Industry-based symbol quick-pick: browse the EastMoney L1/L2/L3 hierarchy or
// search it, then choose constituents. Shared by the compare and valuation pages.
import { tr } from "./i18n.js";

let treePromise = null;
let activePicker = null;

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mv = (v) =>
  v == null ? "" : v >= 1e12 ? `${(v / 1e12).toFixed(2)}万亿` : v >= 1e8 ? `${(v / 1e8).toFixed(0)}亿` : String(v);

export function loadIndustryTree(ctx) {
  if (!treePromise) {
    treePromise = ctx.api("/api/industries").then((b) => b.levels || []);
  }
  return treePromise;
}

export function resetIndustryTree() {
  treePromise = null;
}

export function closeIndustryPicker() {
  if (activePicker) {
    activePicker.remove();
    activePicker = null;
  }
}

function flatten(tree, out = []) {
  for (const n of tree || []) {
    out.push(n);
    if (n.children?.length) flatten(n.children, out);
  }
  return out;
}

export function searchIndustries(tree, q, limit = 6) {
  const text = (q || "").trim().toLowerCase();
  if (!text) return [];
  return flatten(tree)
    .filter((n) => (n.name || "").toLowerCase().includes(text))
    .slice(0, limit);
}

export function industryItemHtml(node) {
  return `<button type="button" class="suggest-item industry-item" data-industry="${esc(node.code)}">
    <span class="industry-badge">${tr("行业", "Sector")}</span>
    <span>${esc(node.name)}</span>
    <code class="muted">${node.member_count} ${tr("只", "stocks")}</code>
  </button>`;
}

// Open the browse → constituent-pick modal. `onAdd(members)` receives the chosen
// `[{symbol, name}]` list; the caller enforces its own max and repaints chips.
export function openIndustryPicker(ctx, { tree, selected, max, onAdd, initialCode }) {
  closeIndustryPicker();
  const selectedSet = new Set(selected || []);
  const limit = Math.max(0, (max || 8) - selectedSet.size);

  const backdrop = document.createElement("div");
  backdrop.className = "industry-backdrop";
  const panel = document.createElement("div");
  panel.className = "industry-panel";
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);
  activePicker = backdrop;

  let view = "browse"; // "browse" | "pick"
  let path = []; // nodes from root to current drill-down level
  let pickNode = null;
  let members = null;
  let checked = new Set();

  function close() {
    closeIndustryPicker();
  }
  function currentChildren() {
    return path.length ? path[path.length - 1].children || [] : tree || [];
  }

  function render() {
    if (view === "browse") renderBrowse();
    else renderPick();
  }

  function renderBrowse() {
    const crumbs = [{ name: tr("全部行业", "All sectors"), index: -1 }, ...path.map((n, i) => ({ name: n.name, index: i }))];
    const breadcrumb = crumbs
      .map(
        (c, i) =>
          `<button type="button" class="industry-crumb" data-crumb="${c.index}">${esc(c.name)}</button>${i < crumbs.length - 1 ? '<span class="muted">/</span>' : ""}`,
      )
      .join("");
    const rows = currentChildren()
      .map((n) => {
        const hasChildren = !!n.children?.length;
        return `<div class="industry-row">
          <button type="button" class="industry-row-name" data-node="${esc(n.code)}" data-has="${hasChildren ? "1" : "0"}">
            <span>${esc(n.name)}</span> <code class="muted">${n.member_count} ${tr("只", "stocks")}</code>
          </button>
          <button type="button" class="industry-row-pick" data-node="${esc(n.code)}">${tr("选成分股", "Pick")}</button>
        </div>`;
      })
      .join("");
    panel.innerHTML = `
      <div class="industry-head">
        <span class="industry-title">${tr("按行业选股", "Pick by sector")}</span>
        <button type="button" class="industry-close" data-act="close">×</button>
      </div>
      <div class="industry-breadcrumb">${breadcrumb}</div>
      <div class="industry-list">${rows || `<div class="muted">${tr("无数据", "No data")}</div>`}</div>`;
  }

  async function renderPick() {
    panel.innerHTML = `
      <div class="industry-head">
        <button type="button" class="industry-back" data-act="back">← ${tr("返回", "Back")}</button>
        <span class="industry-title">${esc(pickNode?.name || "")} · ${tr("选成分股", "Constituents")}</span>
        <button type="button" class="industry-close" data-act="close">×</button>
      </div>
      <div class="industry-list industry-members"><div class="muted">${tr("加载中…", "Loading…")}</div></div>
      <div class="industry-foot"></div>`;
    try {
      const body = await ctx.api(`/api/industries/${encodeURIComponent(pickNode.code)}/members`);
      members = (body.rows || []).map((r) => ({ symbol: r.symbol, name: r.name || r.symbol, market_cap: r.market_cap }));
    } catch (err) {
      members = [];
      panel.querySelector(".industry-members").innerHTML = `<div class="err">${esc(err.message)}</div>`;
      panel.querySelector(".industry-foot").innerHTML = "";
      return;
    }
    checked = new Set(members.filter((m) => selectedSet.has(m.symbol)).map((m) => m.symbol));
    paintMembers();
  }

  function paintMembers() {
    const list = panel.querySelector(".industry-members");
    if (!list) return;
    list.innerHTML = members.length
      ? members
          .map((m) => {
            const isSel = selectedSet.has(m.symbol);
            const isChecked = checked.has(m.symbol);
            return `<label class="industry-member${isSel ? " is-selected" : ""}">
              <input type="checkbox" data-symbol="${esc(m.symbol)}" ${isChecked ? "checked" : ""} ${isSel ? "disabled" : ""}>
              <span class="industry-member-name">${esc(m.name)}</span>
              <code class="muted">${esc(m.symbol)}</code>
              <span class="industry-member-mv muted">${mv(m.market_cap)}</span>
            </label>`;
          })
          .join("")
      : `<div class="muted">${tr("该行业无成分股", "No constituents")}</div>`;
    paintFoot();
  }

  function paintFoot() {
    const foot = panel.querySelector(".industry-foot");
    if (!foot) return;
    const newCount = [...checked].filter((s) => !selectedSet.has(s)).length;
    foot.innerHTML = `
      <button type="button" class="button" data-act="all">${tr("全选", "Select all")}</button>
      <span class="muted">${tr("已选 {n} 只", "Selected {n}").replace("{n}", newCount)} / ${tr("还可选 {m} 只", "{m} left").replace("{m}", limit)}</span>
      <span class="industry-foot-spacer"></span>
      <button type="button" class="button" data-act="cancel">${tr("取消", "Cancel")}</button>
      <button type="button" class="button button-primary" data-act="confirm" ${newCount ? "" : "disabled"}>${tr("加入 {n} 只", "Add {n}").replace("{n}", newCount)}</button>`;
  }

  panel.addEventListener("click", (e) => {
    const closeBtn = e.target.closest('[data-act="close"]');
    if (closeBtn) { close(); return; }
    const cancelBtn = e.target.closest('[data-act="cancel"]');
    if (cancelBtn) { close(); return; }
    const backBtn = e.target.closest('[data-act="back"]');
    if (backBtn) { view = "browse"; members = null; pickNode = null; render(); return; }
    const crumb = e.target.closest("[data-crumb]");
    if (crumb) {
      const idx = Number(crumb.dataset.crumb);
      path = idx < 0 ? [] : path.slice(0, idx + 1);
      render();
      return;
    }
    const pickBtn = e.target.closest(".industry-row-pick");
    if (pickBtn) { enterPick(pickBtn.dataset.node); return; }
    const nameBtn = e.target.closest(".industry-row-name");
    if (nameBtn) {
      if (nameBtn.dataset.has === "1") drill(nameBtn.dataset.node);
      else enterPick(nameBtn.dataset.node);
      return;
    }
    const allBtn = e.target.closest('[data-act="all"]');
    if (allBtn) {
      const available = members.filter((m) => !selectedSet.has(m.symbol));
      const newCount = [...checked].filter((s) => !selectedSet.has(s)).length;
      const target = Math.min(limit, available.length);
      if (newCount < target) {
        for (const m of available) {
          if ([...checked].filter((s) => !selectedSet.has(s)).length >= target) break;
          checked.add(m.symbol);
        }
      } else {
        checked = new Set(members.filter((m) => selectedSet.has(m.symbol)).map((m) => m.symbol));
      }
      paintMembers();
      return;
    }
    const confirmBtn = e.target.closest('[data-act="confirm"]');
    if (confirmBtn && !confirmBtn.disabled) {
      const chosen = members.filter((m) => checked.has(m.symbol) && !selectedSet.has(m.symbol));
      close();
      if (chosen.length) onAdd(chosen.map((m) => ({ symbol: m.symbol, name: m.name })));
      return;
    }
  });

  panel.addEventListener("change", (e) => {
    const box = e.target.closest('input[type="checkbox"][data-symbol]');
    if (!box) return;
    const sym = box.dataset.symbol;
    if (box.checked) {
      const newCount = [...checked].filter((s) => !selectedSet.has(s)).length;
      if (newCount >= limit) { box.checked = false; return; }
      checked.add(sym);
    } else {
      checked.delete(sym);
    }
    paintFoot();
  });

  function drill(code) {
    const node = flatten(tree).find((n) => n.code === code);
    if (node) { path.push(node); render(); }
  }
  function enterPick(code) {
    const node = flatten(tree).find((n) => n.code === code);
    if (!node) return;
    pickNode = node;
    view = "pick";
    render();
  }

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", function onKey(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); }
  });

  if (initialCode) enterPick(initialCode);
  else render();
}
