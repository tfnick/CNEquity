# 后台「估值」菜单技术设计文档

---
**文档元信息**
- 需求名称：估值对比（多标的估值指标折线图：PE / PB / PS / 动态PE / 市值）
- PRD 来源：对话输入
- 生成时间：2026-12-07
- 项目路径：D:\code\cbkk\CNEquity
- 技术栈：Python 3.11+ / FastAPI（`cne serve`）/ 原生 JS + esbuild + echarts / Polars
- 模板类型：标准模板（增量扩展）
- 澄清记录：2（菜单层级、附加指标）
---

## 目录
- [1. 需求概述](#1-需求概述)
- [2. 架构设计](#2-架构设计)
- [3. 接口设计](#3-接口设计)
- [4. 数据与图表](#4-数据与图表)
- [5. 非功能需求](#5-非功能需求)
- [6. 风险点与待确认项](#6-风险点与待确认项)
- [7. 常见问题与故障排查](#7-常见问题与故障排查)
- [8. 开发排期](#8-开发排期)
- [9. 设计自检清单](#9-设计自检清单)

---

## 1. 需求概述

### 1.1 背景与价值

**背景**：`valuation_metrics` 数据集已存有 `pe_ttm`（PE-TTM）、`pb`（PB）、`ps_ttm`（PS-TTM）、`pe_dynamic`（动态PE）、`total_mv`/`float_mv`（总/流通市值）等估值指标，按 `(symbol, trade_date)` 日频存储（月分区）。但控制台目前只有「选股对比」（财务指标表格），没有估值时间序列的图形化对比入口。

**业务价值**：用折线图直观对比多个标的的估值水平及其走势（如「茅台 vs 五粮液 的 PE 过去 5 年走势」），一眼看出谁更贵、估值是在抬升还是收敛。

**目标用户**：使用 `cne serve` 控制台的分析者。

### 1.2 核心功能

| 功能 | 描述 | 优先级 |
|------|------|--------|
| 标的输入 | 名称/代码搜索（复用 `/api/instruments/search`） | P0 |
| 时间范围 | 单选：过去 3 年 / 5 年 / 10 年 | P0 |
| PE 折线图 | 多标的 `pe_ttm` 折线 | P0 |
| PB 折线图 | 多标的 `pb` 折线 | P0 |
| PS 折线图 | 多标的 `ps_ttm` 折线（PM 建议） | P0 |
| 动态 PE 折线图 | 多标的 `pe_dynamic` 折线（PM 建议） | P1 |
| 市值折线图 | 多标的 `total_mv` / `float_mv` 折线（亿元，PM 建议） | P1 |
| 成交额折线图 | 多标的 `amount`（来自 `daily_bars`）折线（亿元） | P1 |

### 1.3 影响范围

**新增模块**
- `src/cnequity/serve/valuation.py` —— 估值查询接口（或并入 `compare.py`）。
- `frontend/src/valuation.js` —— 「估值」页面（render/close）。
- `frontend/src/charts.js` —— 新增 `valuationLine` 折线图助手（复用 `mount`/`tokens`）。

**修改模块**
- `src/cnequity/serve/app.py` —— 注册估值接口路由。
- `frontend/src/main.js` —— `navItems()` 加「估值」、`route()` 加 `#/valuation` 分支与 close。
- `src/cnequity/serve/static/bundle.js` / `styles.css` —— `npm run build` 重建。

**对采集/数据的影响：零**。只读，复用鉴权中间件。

### 1.4 澄清记录

| 问题 | 用户答案 | 设计落地 |
|------|---------|---------|
| 估值菜单怎么呈现 | 平级独立菜单项 | 导航栏加「估值」，与「选股」平级，`#/valuation` |
| 附加指标 | 全部都要 | PE / PB / PS / 动态PE / 总市值 / 流通市值 折线图；另补 成交额 折线图（`daily_bars.amount`） |

---

## 2. 架构设计

### 2.1 整体架构

与「选股对比」同构：前端页面 → 1 个只读接口 → 复用 `reader.load("valuation_metrics")`；图表复用 `charts.js` 的 echarts 基础设施。

```mermaid
graph TD
    subgraph FRONT["前端 frontend/src"]
        NAV["main.js · navItems() + route()"]
        VAL["valuation.js · 估值页"]:::new
        CHART["charts.js · valuationLine 折线助手"]:::new
    end

    subgraph SERVE["后端 serve/（FastAPI）"]
        SRCH["GET /api/instruments/search\n既有·复用"]
        QRY["GET /api/valuation"]:::new
    end

    subgraph QUERY["查询层 query/"]
        READER["reader.load('valuation_metrics')\n既有·复用"]
        BARS["reader.load('daily_bars')\n既有·复用·amount 成交额"]
    end

    NAV --> VAL
    VAL -->|"标的搜索"| SRCH
    VAL -->|"估值查询"| QRY
    QRY --> READER
    QRY --> BARS
    VAL --> CHART

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 2.2 模块划分

| 模块 | 路径 | 职责 |
|------|------|------|
| 估值接口 | `serve/valuation.py` | 参数校验、`load("valuation_metrics")`、返回宽表 |
| 估值页 | `frontend/src/valuation.js` | 标的搜索 + 时间单选 + 七张折线图渲染 |
| 折线助手 | `frontend/src/charts.js::valuationLine` | 通用多序列折线图（复用 `mount`/`tokens`/`LineChart`） |
| 导航 | `frontend/src/main.js` | 「估值」菜单 + 路由 + close |

### 2.3 技术选型（零新增）

| 分类 | 选型 | 理由 |
|------|------|------|
| 数据 | `valuation_metrics` 数据集 | 已含 PE/PB/PS/动态PE/市值，日频 |
| 读取 | `reader.load` | 复用日期/symbol 过滤 |
| 图表 | echarts `LineChart` | 已在 `charts.js` 注册，`--series-1..5` 取色 |
| 标的搜索 | `/api/instruments/search` | 与选股对比复用 |

### 2.4 设计决策记录

| 编号 | 决策 | 理由 |
|------|------|------|
| ADR-001 | 新增 `/api/valuation` 返回**宽表**（symbol×date 行，含各估值列） | 一次请求取全 6 个指标，前端按列拆图，避免 6 次请求 |
| ADR-002 | 折线助手放在 `charts.js`（`valuationLine`），不放页面内 | 复用 `mount`/主题 token/`disposeAll` 生命周期管理 |
| ADR-003 | 市值按「亿元」展示（值/1e8），比率原样 | `total_mv`/`float_mv` 原始为元，量级大，亿元更可读 |
| ADR-004 | 每图一条线/标的，用 `--series-N` 顺序取色 | 与全站系列色一致，多标的自动配色 |
| ADR-005 | 成交额从 `daily_bars` 读 `amount`，接口返回 `valuation` + `amount` 两个数组 | 两个数据集日频不同（估值 snapshot vs 行情密集），分数组返回、各画各的 x 轴，避免强行对齐 |

---

## 3. 接口设计

### 3.1 接口总览

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/instruments/search` | 既有，标的搜索（复用） |
| GET | `/api/valuation` | 新增，多标的估值宽表查询 |

### 3.2 GET /api/valuation

**用途**：拉取多个标的在时间窗口内的估值指标。

**请求**：
```
GET /api/valuation?symbols=600519.SH,000858.SZ&start=2024-01-01&end=2026-12-07
```

**参数**：

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `symbols` | string | 是 | 逗号分隔，≤10 个 |
| `start` | date | 否 | `YYYY-MM-DD`；缺省不限 |
| `end` | date | 否 | `YYYY-MM-DD`；缺省=今天 |

**响应**：
```json
{
  "valuation": [
    {"symbol": "600519.SH", "trade_date": "2026-12-05",
     "pe_ttm": 30.5, "pb": 8.2, "ps_ttm": 12.1, "pe_dynamic": 28.0,
     "total_mv": 210000000000.0, "float_mv": 210000000000.0}
  ],
  "amount": [
    {"symbol": "600519.SH", "trade_date": "2026-12-05", "amount": 3800000000.0}
  ]
}
```

**实现**：参数校验（`symbols` 非空、≤10）→ 两个只读读取：
1. `load("valuation_metrics", symbols=…, start=start, end=end, config=view.config)` → 保留 `symbol/trade_date/pe_ttm/pb/ps_ttm/pe_dynamic/total_mv/float_mv`。
2. `load("daily_bars", symbols=…, start=start, end=end, config=view.config)` → 保留 `symbol/trade_date/amount`（成交额）。

分别 `to_dicts()` 放入 `valuation`/`amount`。`ReaderError` → 422。

---

## 4. 数据与图表

### 4.1 数据字段与图表映射

| 字段 | 含义 | 单位 | 图类型 |
|------|------|------|--------|
| `pe_ttm` | 市盈率(TTM) | 倍 | 折线 |
| `pb` | 市净率 | 倍 | 折线 |
| `ps_ttm` | 市销率(TTM) | 倍 | 折线 |
| `pe_dynamic` | 动态市盈率 | 倍 | 折线 |
| `total_mv` | 总市值 | 元 → 亿元 | 折线 |
| `float_mv` | 流通市值 | 元 → 亿元 | 折线 |
| `amount`（`daily_bars`） | 成交额 | 元 → 亿元 | 折线 |

> `value_rules.zero_is_missing`：这些字段 0 值被归一化为 null（0 是占位，非真实值），前端折线自然断点，不画成 0。

### 4.2 折线助手 `valuationLine(el, {title, series, unit})`

复用 `charts.js` 的 `mount`/`tokens`，`series = [{name, data: [{x: date, y: value}]}]`：

- `xAxis`：category（`trade_date` 升序），`hideOverlap` 轴标签。
- `yAxis`：value，市值用「亿元」`formatter`（`v/1e8`）。
- `series`：`type:"line"`，`showSymbol:false`，颜色 `--series-N`，`connectNulls:false`（0 缺失自然断线）。
- `legend` + `tooltip(trigger:"axis")` + `dataZoom`（inside + slider）。

### 4.3 页面流程

```mermaid
graph TD
    A(["用户进入 #/valuation 估值页"]):::new
    B["搜索添加标的（名称/代码）"]:::new
    C["选时间：过去3年/5年/10年"]:::new
    D["点「估值」"]:::new
    E["GET /api/valuation"]:::new
    F["reader.load('valuation_metrics')"]:::new
    G{"返回是否有数据?"}
    H["前端按列拆 6 个序列\n每图一条线/标的"]:::new
    I["valuationLine 渲染七张折线图\nPE/PB/PS/动态PE/总市值/流通市值/成交额"]:::new
    J(["空态：提示该区间无估值数据"])
    K(["异常：422 错误提示"])

    A --> B --> C --> D --> E --> F --> G
    G -->|是| H --> I
    G -->|否| J
    E -->|参数错误| K

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

---

## 5. 非功能需求

| 维度 | 要求 | 手段 |
|------|------|------|
| 只读安全 | 不写数据 | 复用鉴权中间件；仅 GET |
| 性能 | 单次估值 < 数百 ms | 有限 symbols 已做日期分区剪枝；symbols≤10 |
| 可用性 | 空态/异常可见 | 空态提示；422 错误文案 |
| 可维护 | 图表与主题一致 | 复用 `charts.js` 的 `tokens`/`mount` |

---

## 6. 风险点与待确认项

| 风险 | 等级 | 应对 |
|------|------|------|
| 历史覆盖不足（baostock 通常 2016 起） | 中 | 前端在空数据/短序列时提示「该区间无数据/需回填」；「过去10年」早期可能缺 |
| `total_mv`/`float_mv` 因 `total_mv_basis` 口径不一 | 低 | 图表用原始值，不跨口径混算；需要时再按 `total_mv_basis` 分面 |
| 标的过多折线拥挤 | 低 | symbols≤10 上限；legend 可点选隐藏单标的 |

**已澄清**：估值=平级独立菜单项；附加指标=全部（PS/动态PE/市值）。

**待确认**：无。

---

## 7. 常见问题与故障排查

| 问题 | 原因 | 解决 |
|------|------|------|
| 折线在某个点断开 | `zero_is_missing` 将 0 归一为 null（真实缺失） | 属预期；确认是否需 `cne backfill valuation_metrics` |
| 「过去10年」只有近几段有数据 | baostock 历史下限约 2016 | 属数据覆盖边界，非 bug |
| 页面空白/菜单没有「估值」 | 改了 `main.js` 未重建 bundle | `cd frontend && npm run build` |

---

## 8. 开发排期

| 阶段 | 任务 | 交付物 |
|------|------|--------|
| 后端 | `/api/valuation` 接口 + 路由 | 可 curl 的端点 |
| 图表 | `charts.js::valuationLine` 折线助手 | 可复用折线组件 |
| 前端 | `valuation.js` + `main.js` 导航/路由 + 构建 | 可交互页面 |
| 验证 | 茅台/五粮液 PE/PB 手测 | 手工验证 |

---

## 9. 设计自检清单

### 一致性 ✅
- [x] 接口风格对齐 `/api/financial-metrics`、`/api/instruments/search`（GET + 只读 + 422）
- [x] 前端模块对齐 `compare.js`（render/close 成对、`tr()` 双语、复用搜索/时间单选）
- [x] 图表复用 `charts.js` 的 `mount`/`tokens`/`LineChart`

### 完整性 ✅
- [x] 覆盖 PE、PB 折线 + PM 建议的 PS/动态PE/市值折线
- [x] 标的搜索 + 时间单选（3/5/10年）
- [x] 空态/异常/覆盖边界已处理

### 可行性 ✅
- [x] 纯只读、无存储变更、无新依赖
- [x] 后端直接 `load("valuation_metrics")`；前端直接 echarts 折线
- [x] 图表（mermaid）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无
