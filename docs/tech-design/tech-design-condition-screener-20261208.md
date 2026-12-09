---
需求名称: 条件选股（估值/财务指标条件筛选 + 固定结果列）
PRD 来源: 对话输入
生成时间: 2026-12-08
项目路径: D:\code\cbkk\CNEquity
技术栈: Python 3.11+ / FastAPI（cne serve）/ 原生 JS + esbuild + echarts / Polars
模板类型: 标准模板（增量扩展）
文档版本: v1.0
---

# 条件选股（估值/财务指标条件筛选）技术设计文档

> 目标：在现有「选股」页新增一个「条件选股」页签，用户按「指标 + 报告期 + 口径 + 运算符 + 阈值」组合若干条件（AND），对全 A 市场筛选，结果以固定列（名称/代码/行业 + PE最新/PE历史区间/股息率/PB/总市值）按总市值降序展示。
>
> 本文是对既有「选股对比」功能的**增量扩展**（`docs/tech-design/tech-design-stock-compare-20261207.md`），复用其指标引擎与数据源，不新增数据集、不修改湖表 schema。

---

## 目录

- [1. 需求概述](#1-需求概述)
- [2. 架构设计](#2-架构设计)
- [3. 接口设计](#3-接口设计)
- [4. 数据与计算](#4-数据与计算)
- [5. 前端设计](#5-前端设计)
- [6. 非功能需求](#6-非功能需求)
- [7. 风险点与待确认项](#7-风险点与待确认项)
- [8. 开发排期](#8-开发排期)
- [9. 设计自检清单](#9-设计自检清单)

---

## 1. 需求概述

### 1.1 背景与价值

**背景**：现有「选股」页（`#/compare`）只支持「手动挑选 ≤10 只标的 → 多指标 × 值/同比/环比对比」。要回答「哪些股票满足某条件」这类问题，用户必须自己知道候选标的并逐个填进去，无法全市场扫描。

**业务价值**：把「选标的」交给条件筛选，让用户直接得到「PE(最新)≤10 且 2025Q3 毛利率同比下降超过 2%」的命中列表，并附上关键估值/股息指标，形成「条件选股 → 结果浏览 → 跳转估值/诊断」的闭环。

**目标用户**：使用 `cne serve` 控制台的分析者。

### 1.2 核心功能

| 功能 | 描述 | 优先级 |
|------|------|--------|
| 条件构建 | 估值条件（PE/PB/PS/动态PE/股息率/市值，最新值）+ 财务条件（任意指标 + 报告期 + 口径 + 值/同比/环比） | P0 |
| 运算符 | 单阈值（`<`/`≤`/`>`/`≥`）与区间（`between`） | P0 |
| 条件组合 | 多条件之间全部 AND | P0 |
| 股票池 | 全 A（沪深京），默认剔除 ST/停牌，金融股可选剔除 | P0 |
| 结果列 | 名称/代码/行业 + PE最新/PE历史区间(3年 min~max)/股息率(TTM)/PB/总市值 | P0 |
| 排序 | 全量返回，按总市值降序 | P0 |
| 跳转 | 命中标的可跳转估值/诊断页（复用既有「估值」链接） | P1 |

### 1.3 影响范围

**新增模块**
- `src/cnequity/query/screener.py` —— 条件解析、股票池过滤、结果装配（纯查询，不写）。
- `src/cnequity/serve/screener.py` —— `POST /api/screener` 端点。
- `frontend/src/screener.js` —— 「条件选股」页签（render/close）。

**修改模块**
- `src/cnequity/serve/app.py` —— 注册 `install_screener_routes(app)`。
- `frontend/src/compare.js` —— 加「指标对比 / 条件选股」两个页签（复用估值页的 `.tabs` 模式）。
- `frontend/src/main.js` —— 无需新增导航（沿用 `#/compare`）。
- `src/cnequity/serve/static/bundle.js` / `styles.css` —— `npm run build` 重新生成。

**对采集/数据的影响：零**。全部只读，复用 `reader.load` / `load_financial_metrics` / `ttm_dividend_yield`，不触碰写入路径、数据集 schema 或调度。

### 1.4 澄清记录

| 问题 | 用户答案 | 设计落地 |
|------|---------|---------|
| 接入形态 | 选股页新增「条件选股」页签 | `compare.js` 两个页签，保留既有对比 |
| 条件组合 | 全部 AND | 后端取各条件命中符号集的交集 |
| 股票池 | 全A默认剔 ST/停牌，金融可选剔 | 接口参数 `exclude_financial` 开关 |
| 结果列 | 名称/代码/行业 + PE最新/PE区间/股息率/PB/总市值 | 固定列，见 §4.4 |
| PE 区间窗口 | 过去 3 年 | `pe_ttm` 近 3 年 `min/max` |
| 财务口径 | 每条条件可选口径，默认单季 | 条件体 `basis`，缺省 `single` |
| 排序/上限 | 全返回，按总市值降序 | 后端 `ORDER BY total_mv DESC`，不设条数上限 |

---

## 2. 架构设计

### 2.1 整体架构

```mermaid
graph TD
    subgraph FRONT["前端 frontend/src（原生JS + esbuild）"]
        CMP["compare.js · 选股页（指标对比 / 条件选股 页签）"]
        SCR["screener.js · 条件选股页签"]:::new
    end

    subgraph SERVE["后端 serve/（FastAPI）"]
        SAPI["POST /api/screener"]:::new
    end

    subgraph QUERY["查询层 query/"]
        SENG["screener.py · 条件解析 / 股票池 / 装配"]:::new
        FM["load_financial_metrics()\n既有·复用"]
        DY["ttm_dividend_yield()\n既有·复用"]
        READER["reader.load()\n既有·PIT 读取"]
    end

    subgraph DATA["数据湖（只读）"]
        FSI["financial_statement_items\n全市场 5640 只"]
        VM["valuation_metrics\n当前 1075 只"]
        DB["daily_bars / corporate_actions"]
        INST["instruments / trading_status / industry_members"]
    end

    CMP --> SCR
    SCR -->|"条件查询"| SAPI
    SAPI --> SENG
    SENG --> FM
    SENG --> DY
    SENG --> READER
    FM --> READER
    READER --> FSI
    READER --> VM
    DY --> DB
    SENG --> INST

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 2.2 模块划分

| 模块 | 路径 | 职责 |
|------|------|------|
| 筛选引擎 | `query/screener.py` | 条件拆分、财务/估值条件求交集、股票池过滤、结果列装配 |
| 接口 | `serve/screener.py` | `POST /api/screener`，参数校验，调用引擎 |
| 前端 | `frontend/src/screener.js` | 条件行构建（动态增删）、结果表渲染、估值/诊断跳转 |
| 页签 | `frontend/src/compare.js` | 加「指标对比/条件选股」页签切换 |

### 2.3 技术选型（复用存量，零新增）

| 分类 | 选型 | 理由 |
|------|------|------|
| 财务条件 | `load_financial_metrics(symbols=None)` | 已支持全市场 + 报告期 + 口径 + 值/同比/环比，直接复用 |
| 估值条件/结果 | `reader.load("valuation_metrics")` | 已含 PE/PB/PS/动态PE/市值逐日序列 |
| 股息率 | `query/dividends.ttm_dividend_yield()` | 上一轮已实现，复用 |
| 股票池 | `instruments` + `trading_status` + `industry_members` | 与历史 screener（2026-12-05）口径一致 |
| 请求方式 | POST（结构化条件体） | 条件列表非扁平参数，POST body 更清晰 |

### 2.4 设计决策记录

| 编号 | 决策 | 候选 | 理由 |
|------|------|------|------|
| ADR-001 | 后端求**符号集交集**，前端只管展示 | 1. 后端返回长表，前端过滤<br>2. 后端直接算交集 | 全市场长表体积大；筛选是查询层职责。选 2，响应只含命中行 |
| ADR-002 | 财务条件按 `basis` 分组批量调引擎 | 1. 每条条件单独调一次<br>2. 同 basis 合并一次 | 减少 `financial_statement_items` 读取次数。选 2 |
| ADR-003 | 估值条件与结果列共用一次 `valuation_metrics` 读取 | 1. 条件/结果各读一次<br>2. 读一次近3年，派生最新值与区间 | 避免重复扫描。选 2 |
| ADR-004 | 结果列对无估值数据的符号置 null | 1. 只保留有估值的<br>2. 左连接补 null | 财务条件命中但无估值的股票仍有价值。选 2 |

---

## 3. 接口设计

### 3.1 接口总览

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/screener` | 条件选股（本次新增） |

只读语义，走 `app.py` 既有鉴权/`same-origin`/`maintenance_gate` 中间件。

### 3.2 POST /api/screener

**用途**：按条件列表筛选全 A 市场，返回命中标的与固定结果列。

**请求体**：

```json
{
  "conditions": [
    {"type": "valuation", "metric": "pe_ttm", "op": "lte", "value": 10},
    {"type": "financial", "metric": "gross_margin", "period": "2025Q3", "basis": "single", "field": "yoy", "op": "lt", "value": -0.02}
  ],
  "exclude_financial": false
}
```

**条件字段说明**：

| 字段 | 取值 | 说明 |
|------|------|------|
| `type` | `valuation` / `financial` | 条件类别 |
| `metric` | 估值: `pe_ttm/pb/ps_ttm/pe_dynamic/dividend_yield/total_mv/float_mv`；财务: 任意 `list_metrics()` code | 指标 |
| `period` | `2025Q3`（仅财务） | 报告期 |
| `basis` | `single`(默认)/`cumulative`/`half`/`year`（仅财务） | 口径 |
| `field` | `value`/`yoy`/`qoq`（仅财务） | 用哪个量做条件 |
| `op` | `lt`/`lte`/`gt`/`gte`/`between` | 运算符 |
| `value` | number | 阈值；`between` 时为下界 |
| `value2` | number | `between` 时上界（`value <= x <= value2`） |

**单位语义**（与 `load_financial_metrics` 完全一致，前端按指标 `unit/kind` 提示与换算）：

- `field=value`：金额类单位为元；比率类为小数（0.35=35%）。
- `field=yoy/qoq`：金额类为增速小数（-0.02=-2%）；比率/营运类为百分点差（-0.02=-2pp）。
- 估值条件一律用「最新」交易日快照值；`dividend_yield` 为 TTM 小数。

**响应**：

```json
{
  "as_of": "2026-12-08",
  "count": 123,
  "rows": [
    {
      "symbol": "600519.SH",
      "name": "贵州茅台",
      "industry_l1": "食品饮料",
      "industry_l2": "白酒",
      "industry_l3": "白酒",
      "pe_ttm": 19.25,
      "pe_min": 15.10,
      "pe_max": 35.20,
      "pb": 7.50,
      "total_mv": 1.93e12,
      "dividend_yield": 0.034
    }
  ]
}
```

**参数校验**：条件非空；`type/metric/op` 枚举校验；`op=between` 必填 `value2` 且 `value <= value2`；`period` 格式 `YYYYQn`；财务 `metric` 经 `_resolve_metric` 校验（非法报 422）。条件数上限 `≤ 10`。

**异常处理**：

| 场景 | 状态码 | 说明 |
|------|--------|------|
| 条件为空 / 超限 / 字段非法 | 422 | 复用 `_()` 文案 |
| 财务指标非法 | 422 | 引擎 `ValueError` 透传 |
| 数据集读取失败 | 422 | `ReaderError` 透传 |
| 未配置 | 409 | `_view(request)` |

---

## 4. 数据与计算

### 4.1 数据来源

| 数据 | 用途 | 关键列 | 覆盖 |
|------|------|------|------|
| `financial_statement_items` | 财务条件 | `symbol/report_period/item_code/item_value` | 全市场 5640 只 |
| `valuation_metrics` | 估值条件 + PE/PB/市值列 | `symbol/trade_date/pe_ttm/pb/total_mv` | **当前 1075 只** |
| `daily_bars` | 股息率分母 + 最新收盘 | `symbol/trade_date/close` | 全市场 |
| `corporate_actions` | 股息率分子 | `symbol/ex_date/cash_dividend` | 全市场 |
| `instruments` | 名称/资产类型/交易所 | `symbol/name/asset_type/exchange` | 全市场 |
| `trading_status` | ST/停牌过滤 | `symbol/trade_date/status/risk_warning` | 全市场 |
| `industry_members` | 行业列 + 金融剔除 | `symbol/l1/l2/l3_name` | 全市场 |

> ⚠️ **关键数据约束**：`valuation_metrics` 当前只覆盖 1,075 只（每日恒定）。因此：
> - 估值类**条件**只能在 1,075 只内筛选；
> - 纯财务条件的命中结果中，PE/股息率/PB/市值**列**会对未覆盖的 ~4,500 只显示为空。
>
> 是否把 `valuation_metrics` 回填到全市场，是决定该功能覆盖面的前置数据决策（见 §7）。

### 4.2 核心流程

```mermaid
graph TD
    A(["开始：conditions + exclude_financial"]) --> B["拆分条件<br/>valuation 组 / financial 组"]:::new
    B --> C{"是否有 financial 条件?"}
    C -->|"是"| D["按 basis 分组<br/>调 load_financial_metrics(symbols=None)"]:::new
    C -->|"否"| E["财务命中集 = 全市场"]:::new
    D --> F["逐条过滤 period/field/op<br/>求财务命中符号集"]:::new
    F --> G{"财务命中为空?"}
    G -->|"是"| H(["返回空结果 count=0"]):::new
    G -->|"否"| I["财务命中集"]:::new
    E --> I

    I --> J{"是否有 valuation 条件?"}
    J -->|"是"| K["读 valuation_metrics 最新快照<br/>+ ttm_dividend_yield"]:::new
    K --> L["逐条过滤估值条件<br/>求估值命中符号集"]:::new
    L --> M["交集 = 财务命中 ∩ 估值命中"]:::new
    J -->|"否"| M

    M --> N["股票池过滤<br/>剔 ST/停牌；金融可选剔"]:::new
    N --> O["装配结果列<br/>名称/行业/PE最新/PE区间/PB/市值/股息率"]:::new
    O --> P["按 total_mv 降序"]:::new
    P --> Q(["返回 rows + count + as_of"]):::new

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 4.3 财务条件计算

对财务条件组：

1. 按 `basis` 分组，收集每组的 `metrics` 与 `period` 集合（`min_period` 作 `start`、`max_period` 作 `end`）。
2. 每组调一次 `load_financial_metrics(metrics=…, symbols=None, basis=…, start=…, end=…, as_of=today, pit_mode=best_effort)`。
3. 对每条条件：在返回长表中过滤 `metric == c.metric`、`report_period == c.period`、`field` 列满足 `op/value(value2)`，取命中 `symbol` 集合。
4. 组内（同 basis）与组间（跨 basis）全部取交集。

> 注意：`load_financial_metrics` 对 `symbols=None` 会读全市场；本功能正是复用该能力。`start` 会由引擎自动向前扩 4 个季度作为同比基数，故 `2025Q3` 的 yoy 可正确计算。

### 4.4 估值条件与结果列计算

一次读取 `valuation_metrics`（近 3 年 + 若干交易日余量，按 `end=today`、`start=today-3年`），派生：

| 结果列 | 计算 |
|--------|------|
| `pe_ttm` | 最新交易日 `pe_ttm` |
| `pb` | 最新交易日 `pb` |
| `total_mv` | 最新交易日 `total_mv` |
| `pe_min/pe_max` | 近 3 年 `pe_ttm` 的 `min/max`（按 symbol group_by） |
| `dividend_yield` | `ttm_dividend_yield(daily_bars, corporate_actions)` 最新交易日值 |

估值条件（如有）用同一快照的对应 `metric` 列过滤；`dividend_yield` 条件用最新 TTM 值过滤。

### 4.5 股票池过滤

| 过滤 | 规则 |
|------|------|
| 资产类型 | `instruments.asset_type == 'stock'` 且 `exchange ∈ {SH,SZ,BJ}` |
| ST | 最新 `trading_status.risk_warning == true` 剔除 |
| 停牌 | 最新 `trading_status.status != 'normal'` 剔除 |
| 金融 | `exclude_financial=true` 时，`industry_members` 的 `l1/l2/l3_name` 命中「银行/保险/证券/多元金融/非银金融」剔除 |

---

## 5. 前端设计

### 5.1 页签结构

`compare.js` 顶部加 `.tabs`（复用估值页「估值/诊断」同款）：

- **指标对比**（既有）：现有表单与对比表，逻辑不变。
- **条件选股**（新增）：懒加载 `renderScreener(ctx, host, live)`。

### 5.2 条件构建器（`screener.js`）

- 初始一条空条件行；「+ 加条件」追加，每行可删除。
- 条件行 = 类型下拉（估值/财务）→ 指标下拉（估值固定 7 项；财务走 `/api/financial-metrics/metrics`）→ 财务专用字段（报告期输入 + 口径下拉 + 值/同比/环比下拉）→ 运算符下拉 → 阈值输入（`between` 时两个）。
- 阈值按指标 `unit/kind` 提示单位并换算（金额类亿→元、比率类 %→小数、yoy 比率类 pp→小数）。
- 「排除金融」勾选开关。
- 「筛选」按钮 → `POST /api/screener`。

### 5.3 结果表

- 列：名称/代码、行业(L1/L2/L3)、PE最新、PE区间(min~max)、股息率、PB、总市值。
- 金额/比率格式化复用 compare.js 既有 helper（`fmt`/`yiyi`/`pct`）。
- 每行代码旁「估值」链接（跳 `#/valuation?symbols=…`），行业/名称可点击搜索。
- 空态：「无命中标的，可放宽条件」；接口 422 显示错误信息。

---

## 6. 非功能需求

| 维度 | 要求 | 手段 |
|------|------|------|
| 只读安全 | 不写任何数据 | 复用只读/鉴权中间件；仅 GET/POST 只读语义 |
| 性能 | 全市场财务筛选 < 数秒 | 引擎按 report_period 分区剪枝；按 basis 合并读取 |
| 可用性 | 空结果/异常可见 | 空态文案；422 透传；估值缺失列显示 `-` |
| 可维护 | 指标不漂移 | 指标下拉复用 `/metrics` 目录 |

---

## 7. 风险点与待确认项

| 风险 | 等级 | 应对 |
|------|------|------|
| `valuation_metrics` 只覆盖 1,075 只，估值条件/结果列不全 | 高 | 结果列对缺失置 null 并前端标 `-`；在页签顶部提示覆盖范围；**待确认是否回填到全市场** |
| 财务条件全市场读取耗时/内存 | 中 | 按 basis 分组 + report_period 剪枝；条件 ≤10 |
| 金融行业关键词与源不一致 | 中 | 复用历史 screener 的关键词表，可改 |
| `between` 阈值边界/单位换算错误 | 中 | 前端按 kind 换算；后端用原生单位，单测覆盖 |
| 忘记 `npm run build` | 低 | 现有 CI `frontend check` 校验产物 |

**已澄清**：见 §1.4，7 项全部确认。

**待确认**：是否回填 `valuation_metrics` 至全市场（当前 1,075 只）。

---

## 8. 开发排期

| 阶段 | 任务 | 交付物 |
|------|------|--------|
| 后端 | `query/screener.py` 筛选引擎 + `serve/screener.py` 端点 + 注册 | 可 curl 的 `POST /api/screener` |
| 前端 | `screener.js` 条件构建器 + 结果表 + `compare.js` 页签 + 构建 | 可交互页面 |
| 测试 | 条件解析/交集/股票池/单位换算单测 | `tests/unit/test_screener.py` |
| 验证 | `pe_ttm≤10`、`2025Q3 毛利率同比降>2%` 真实验证 | 手工验证记录 |

---

## 9. 设计自检清单

### 一致性 ✅
- [x] 接口走 `serve/` 只读模式 + `_view(request)` + 422/409 语义，与 `compare.py` 一致
- [x] 前端 `screener.js` render/close 成对，`tr()` 双语，复用 `.tabs`/chart/table helper
- [x] 复用 `load_financial_metrics` / `ttm_dividend_yield` / `list_metrics`，不另造计算

### 完整性 ✅
- [x] 估值条件 + 财务条件（含区间 between）+ AND 组合已覆盖
- [x] 股票池（ST/停牌/金融可选剔）已覆盖
- [x] 固定结果列（PE最新/PE区间/股息率/PB/市值 + 行业）已覆盖
- [x] 空结果/非法指标/数据缺失/超限边界已覆盖

### 可行性 ✅
- [x] 纯只读、无存储变更、无新依赖
- [x] 全市场财务条件直接复用 `load_financial_metrics(symbols=None)`
- [x] 图表（mermaid graph）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无（数据回填 `valuation_metrics` 为外部数据任务，非本功能代码范畴）

---

**文档生成信息**
- 生成工具：prd-to-tech-design skill
- 扫描范围：`serve/compare.py`、`serve/valuation.py`、`query/financial_metrics.py`、`query/dividends.py`、`frontend/src/compare.js`、`docs/tech-design/tech-design-stock-compare-20261207.md`、`docs/tech-design/tech-design-stock-screener-20261205.md`
- 维护者：CNEquity 维护者
- 审核状态：待审核
