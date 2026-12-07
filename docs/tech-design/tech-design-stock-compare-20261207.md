# 后台「选股对比」技术设计文档

---
**文档元信息**
- 需求名称：后台选股对比（多标的 × 多指标 × 累积/区间，值/同比/环比对比）
- PRD 来源：对话输入
- 生成时间：2026-12-07
- 项目路径：D:\code\cbkk\CNEquity
- 技术栈：Python 3.11+ / FastAPI（`cne serve`）/ 原生 JS + esbuild + echarts / Polars
- 模板类型：标准模板（增量扩展）
- 澄清记录：4（后台位置、指标选择、展示形式、标的输入）
---

## 目录
- [1. 需求概述](#1-需求概述)
- [2. 架构设计](#2-架构设计)
- [3. 接口设计](#3-接口设计)
- [4. 数据与计算](#4-数据与计算)
- [5. 非功能需求](#5-非功能需求)
- [6. 风险点与待确认项](#6-风险点与待确认项)
- [7. 常见问题与故障排查](#7-常见问题与故障排查)
- [8. 开发排期](#8-开发排期)
- [9. 设计自检清单](#9-设计自检清单)

---

## 1. 需求概述

### 1.1 背景与价值

**背景**：`cnequity.query.financial_metrics.load_financial_metrics()` 已能计算多标的、多指标在累积/单季/半年/年口径下的值、同比、环比（详见 `docs/tech-design/tech-design-financial-metrics-20261207.md`），但目前只有 Python API 和 MCP 工具两个入口。CNEquity 内置网页控制台（`cne serve`）只有概览/操作/数据集/运行/质量/存储六个页面，没有面向「多标的横向对比」的分析页。

**业务价值**：在控制台加一个「选股」菜单，让用户无需写代码即可快速对比若干标的的同一指标（值/同比/环比）差异，例如「茅台 vs 五粮液 vs 泸州老窖 的毛利率、ROE、合同负债对比」。

**目标用户**：使用 `cne serve` 控制台的分析者。

### 1.2 核心功能

| 功能 | 描述 | 优先级 |
|------|------|--------|
| 标的输入 | 名称搜索（茅台→600519.SH）+ 代码直输（逗号分隔），两者都要 | P0 |
| 指标选择 | 精选常用指标下拉多选 + 自由输入任意 `item_code` | P0 |
| 口径选择 | 累积 / 单季 / 半年 / 年 | P0 |
| 时间范围 | start/end（end 默认至今），可选 as_of | P0 |
| 对比展示 | 表格为主：每指标一块，行=报告期，列=标的×(值/同比/环比) | P0 |
| 指标目录 | 后端提供精选指标目录（code/label/unit/kind），供下拉 | P1 |

### 1.3 影响范围

**新增模块**
- `src/cnequity/serve/compare.py` —— 三个只读端点的数据组装（或并入 `lake.py`）。
- `frontend/src/compare.js` —— 「选股对比」页面（render/close）。

**修改模块**
- `src/cnequity/serve/app.py` —— 注册 3 个新路由。
- `src/cnequity/query/financial_metrics.py` —— 新增 `list_metrics()`（精选指标目录）。
- `frontend/src/main.js` —— `navItems()` 加「选股」、`route()` 加 `#/compare` 分支与 close。
- `src/cnequity/serve/static/bundle.js` / `styles.css` —— `npm run build` 重新生成（已提交产物）。

**对采集/数据的影响：零**。全部只读，复用现有鉴权/same-origin 中间件，不触碰写入路径、数据集 schema 或调度。

### 1.4 澄清记录

| 问题 | 用户答案 | 设计落地 |
|------|---------|---------|
| 「后台」指哪里 | CNEquity 控制台 `cne serve` | 新增 FastAPI 接口 + 前端页面 |
| 指标怎么选 | 精选常用指标 + 自由输入 | `/metrics` 目录接口 + 前端多选 + 自定义输入 |
| 差异怎么展示 | 表格为主 | 前端按 metric 分组 pivot 成对比表 |
| 标的怎么输入 | 两者都要 | `/instruments/search` 名称搜索 + 代码直输 |

---

## 2. 架构设计

### 2.1 整体架构

新增一层极薄的「对比」链路：前端页面 → 3 个只读 HTTP 接口 → 复用既有 `load_financial_metrics()` 引擎。不新增存储、不复制计算逻辑。

```mermaid
graph TD
    subgraph FRONT["前端 frontend/src（原生JS + esbuild + echarts）"]
        NAV["main.js · navItems() + route()"]
        CMP["compare.js · 选股对比页"]:::new
    end

    subgraph SERVE["后端 serve/（FastAPI）"]
        SRCH["GET /api/instruments/search"]:::new
        META["GET /api/financial-metrics/metrics"]:::new
        QRY["GET /api/financial-metrics"]:::new
    end

    subgraph QUERY["查询层 query/"]
        FM["load_financial_metrics()\n既有·复用"]
        READER["reader.load()\n既有·PIT 读取"]
        REG["DERIVED_RATIOS / TURNOVERS\n指标注册表"]
    end

    NAV --> CMP
    CMP -->|"名称搜索"| SRCH
    CMP -->|"指标下拉"| META
    CMP -->|"对比查询"| QRY
    SRCH --> READER
    META --> REG
    QRY --> FM
    FM --> READER

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 2.2 模块划分

| 模块 | 路径 | 职责 |
|------|------|------|
| 对比接口 | `serve/app.py` + `serve/compare.py` | 3 个只读路由，参数校验、调用引擎、返回 JSON |
| 指标目录 | `query/financial_metrics.py::list_metrics()` | 从注册表 + 精选 item 子集生成 `code/label/unit/kind` |
| 对比页 | `frontend/src/compare.js` | 表单（标的/指标/口径/时间）+ 对比表渲染 |
| 导航 | `frontend/src/main.js` | 菜单项 + 路由分支 + close |

### 2.3 技术选型（复用存量，零新增）

| 分类 | 选型 | 理由 |
|------|------|------|
| 后端 | FastAPI（`serve/app.py` 既有模式） | 与 `/api/read/{dataset}` 等只读接口一致 |
| 计算 | `load_financial_metrics()` | 已实现、已测试的引擎，直接复用 |
| 名称搜索 | `reader.load("instruments")` + 过滤 | 复用 MCP `resolve_symbol` 的同款逻辑（`mcp_server/tools.py:300`） |
| 前端 | 原生 JS + esbuild + echarts | 与 `ops.js`/`runs.js` 同构 |
| 图表 | 暂不引入新图（表格为主） | 后续可加 echarts 趋势图 |

### 2.4 设计决策记录

| 编号 | 决策 | 候选 | 理由 |
|------|------|------|------|
| ADR-001 | 后端返回**长表**，前端 pivot | 1. 后端直接 pivot 成对比表<br>2. 返回长表 | 引擎返回长表是稳定契约；对比表是展示层关注点。选 2，后端薄、前端灵活 |
| ADR-002 | 指标下拉走 `/metrics` 目录接口 | 1. 前端硬编码列表<br>2. 后端下发目录 | 目录来自 `DERIVED_RATIOS`/`TURNOVERS` 注册表，后端下发避免前端与引擎漂移。选 2 |
| ADR-003 | 名称搜索走独立 `/instruments/search` | 1. 复用 `/api/read/instruments`<br>2. 独立轻量接口 | `/api/read` 是通用读取且限 1000 行；搜索只需 code/name 子集。选 2 |
| ADR-004 | 对比查询加参数上限（symbols≤10、metrics≤20） | 1. 不限<br>2. 限 | 控制页一次读取规模，避免无界响应。选 2 |

---

## 3. 接口设计

### 3.1 接口总览

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/instruments/search?q=&limit=` | 名称/代码模糊搜索 → 标的列表 |
| GET | `/api/financial-metrics/metrics` | 精选指标目录（供下拉） |
| GET | `/api/financial-metrics` | 多标的多指标 值/同比/环比 查询 |

三者均为只读，走 `app.py` 既有鉴权/`same-origin`/`maintenance_gate` 中间件。

### 3.2 GET /api/instruments/search

**用途**：名称片段或代码前缀 → 候选标的。

**请求**：`GET /api/instruments/search?q=茅台&limit=20`

**响应**：
```json
{"symbols": [
  {"symbol": "600519.SH", "name": "贵州茅台", "exchange": "SH",
   "asset_type": "stock", "list_date": "2001-08-27", "delist_date": null}
]}
```

**实现**（复用 `resolve_symbol` 逻辑）：`reader.load("instruments", config=view.config)`，过滤 `symbol` 大写前缀 或 `name` 包含 `q`；`delist_date` 非空排在后面（退市股仍返回并标注）。

### 3.3 GET /api/financial-metrics/metrics

**用途**：精选指标目录（下拉多选的数据源，也标注中文名/单位/类型）。

**响应**：
```json
{"metrics": [
  {"code": "revenue", "label": "营业总收入", "unit": "yuan", "kind": "duration"},
  {"code": "gross_margin", "label": "销售毛利率", "unit": "percent", "kind": "ratio"},
  {"code": "roe", "label": "净资产收益率(平均)", "unit": "percent", "kind": "turnover"},
  {"code": "contract_liab", "label": "合同负债", "unit": "yuan", "kind": "instant"}
]}
```

**实现**：`list_metrics()` 汇总 `DERIVED_RATIOS`、`TURNOVERS` 全量 + 一个精选 item 子集（营收/营业成本/归母净利/净利润/总资产/总负债/股东权益/合同负债/在建工程/存货/应收/货币资金/经营现金流/三费等）。

### 3.4 GET /api/financial-metrics

**用途**：核心对比查询，返回长表。

**请求**：
```
GET /api/financial-metrics?symbols=600519.SH,000858.SZ&metrics=revenue,gross_margin,roe&basis=single&start=2020&end=2026
```

**参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `symbols` | string | 是 | 逗号分隔，≤10 个 |
| `metrics` | string | 是 | 逗号分隔，≤20 个 |
| `basis` | string | 否 | `cumulative`(默认)/`single`/`half`/`year` |
| `start` | string | 否 | `2020` / `2020Q1` / `2020-01-01` |
| `end` | string | 否 | 同上；缺省=至今 |
| `as_of` | date | 否 | 知识截止日；缺省=今天 |
| `pit_mode` | string | 否 | `best_effort`(默认)/`strict` |

**响应**：
```json
{
  "basis": "single",
  "as_of": "2026-12-07",
  "rows": [
    {"symbol": "600519.SH", "report_period": "2020Q1", "metric": "revenue",
     "basis": "single", "value": 24405000000.0, "yoy": 0.12, "qoq": -0.31,
     "unit": "yuan", "label": "营业总收入"}
  ]
}
```

**实现**：参数校验（`symbols`/`metrics` 非空、超限报 422；`basis`/`pit_mode` 枚举校验）→ `load_financial_metrics(metrics=…, symbols=…, basis=…, start=…, end=…, as_of=…, pit_mode=…, config=view.config)` → `rows = df.to_dicts()`。`ValueError`/`ReaderError` → 422。

### 3.5 前端页面结构

**路由**：`#/compare`；`navItems()` 增加 `["compare", tr("选股", "Compare"), "#/compare"]`；`route()` 加 `else if (location.hash.startsWith("#/compare")) await renderCompare(ctx)`，并在 close 区调用 `closeCompare()`。

**页面（`compare.js`）**：
- **标的区**：搜索框（debounce 300ms 调 `/instruments/search`）+ 已选 chips；下方一个代码直输框（逗号分隔，直接解析，跳过搜索）。
- **指标区**：拉 `/metrics` 渲染分组多选（盈利能力/费用率/营运/偿债/现金流/资产负债）；「+ 自定义」输入框追加任意 `item_code`。
- **口径区**：累积/单季/半年/年 单选；start/end 输入（end 留空=至今）；as_of 可选。
- **结果区**：按 `metric` 分组；每组一张表——行=报告期（升序），每个标的 3 列（值/同比/环比）；值按 `unit` 格式化（元→亿、percent→%、times→次、days→天），同比/环比按比率类显示 pp、金额类显示 %。
- **空态/错误**：无数据提示「该区间无数据/需回填」；接口 422 显示错误信息。

---

## 4. 数据与计算

**无任何存储变更**。计算口径完全沿用 `financial_metrics` 引擎：

- 值/同比/环比的语义（duration 差分、instant 期末值、ratio 派生、turnover 平均余额+年化）见 `tech-design-financial-metrics-20261207.md`。
- 本功能只负责「参数 → `load_financial_metrics` → 长表 → 前端 pivot」。

前端 pivot 逻辑（伪代码）：
```
rows 按 metric 分组
  对每组：report_period 升序为行索引；对每个 symbol 生成 3 列（value/yoy/qoq）
```

---

## 5. 非功能需求

| 维度 | 要求 | 手段 |
|------|------|------|
| 只读安全 | 不写任何数据 | 复用 `read_only`/鉴权中间件；接口仅 GET |
| 性能 | 单次对比 < 数百 ms | 引擎对有限 symbols 已做分区剪枝；symbols≤10、metrics≤20 上限 |
| 可用性 | 空结果/异常可见 | 空态与 422 错误文案；`load_financial_metrics` 返回空表时前端提示 |
| 可维护 | 前端与引擎不漂移 | `/metrics` 目录由后端注册表生成 |

---

## 6. 风险点与待确认项

| 风险 | 等级 | 应对 |
|------|------|------|
| 忘记 `npm run build`，页面不更新 | 中 | 文档/README 标注构建步骤；CI 已有 `frontend check`（build 后 `git diff --exit-code` 校验产物） |
| 名称搜索每次敲键全量读 instruments | 低 | 前端 debounce + 后端 `limit` 截断 |
| 自由输入非法 item_code | 低 | 引擎 `_resolve_metric` 抛错 → 422 提示 |
| 指标目录与注册表漂移 | 低 | `list_metrics()` 直接从注册表生成 |

**已澄清**：后台=cne serve；指标=精选+自由输入；展示=表格为主；标的=代码直输+名称搜索。

**待确认**：无（生成前已澄清 4 项）。

---

## 7. 常见问题与故障排查

| 问题 | 原因 | 解决 |
|------|------|------|
| 页面空白/菜单没有「选股」 | 改了 `main.js` 但没重建 bundle | `cd frontend && npm install && npm run build` |
| 接口 422 `unknown financial item` | 自由输入了不存在的指标 | 用 `/metrics` 里的 code，或 `statement_type:item_code` 消歧 |
| 某些期 value 为 null | 该标的该期该指标无数据 | 属诚实空值；确认是否需 `cne backfill financial_statement_items` |
| 同比/环比看着像「增速」但指标是比率 | 比率类按 pp 差、金额类按增速 | 前端按 `unit`/`kind` 区分格式化 |

---

## 8. 开发排期

| 阶段 | 任务 | 交付物 |
|------|------|--------|
| 后端 | `list_metrics()` + 3 个接口 + 路由注册 | 可 curl 的 3 个端点 |
| 前端 | `compare.js` + `main.js` 导航/路由 + 构建 | 可交互页面 |
| 测试 | `serve/compare.py` 单测（参数校验、空态）+ `financial_metrics.list_metrics` 测试 | `tests/unit/test_serve_compare.py` |
| 验证 | 茅台/五粮液/泸州老窖 对比手测 | 手工验证 |

---

## 9. 设计自检清单

### 一致性 ✅
- [x] 接口风格对齐 `/api/read/{dataset}`、`/api/datasets/{dataset}/rows`（GET + 只读 + 422 语义）
- [x] 前端模块对齐 `ops.js`/`runs.js`（render/close 成对、`tr()` 双语）
- [x] 复用 `load_financial_metrics` 既有契约，不另造计算

### 完整性 ✅
- [x] 覆盖 1+ 标的、1+ 指标、累积/区间、值/同比/环比对比
- [x] 名称搜索 + 代码直输两种标的输入
- [x] 精选指标 + 自由输入两种指标选择
- [x] 空态/异常/超限边界已处理

### 可行性 ✅
- [x] 纯只读、无存储变更、无新依赖
- [x] 后端直接调既有函数；前端直接复用既有 helper
- [x] 图表（mermaid）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无
