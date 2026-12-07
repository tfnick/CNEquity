# 后台「市场热度」技术设计文档

---
**文档元信息**
- 需求名称：市场热度评估（温度计 + 仓位建议）
- PRD 来源：对话输入
- 生成时间：2026-12-07
- 项目路径：D:\code\cbkk\CNEquity
- 技术栈：Python 3.11+ / FastAPI（`cne serve`）/ 原生 JS + esbuild + echarts / Polars
- 模板类型：标准模板
- 澄清记录：2（市场范围、仓位方向）
---

## 目录
- [1. 需求概述](#1-需求概述)
- [2. 指标与温度模型](#2-指标与温度模型)
- [3. 架构设计](#3-架构设计)
- [4. 接口设计](#4-接口设计)
- [5. 图表设计](#5-图表设计)
- [6. 非功能需求](#6-非功能需求)
- [7. 风险点与待确认项](#7-风险点与待确认项)
- [8. 常见问题与故障排查](#8-常见问题与故障排查)
- [9. 开发排期](#9-开发排期)
- [10. 设计自检清单](#10-设计自检清单)

---

## 1. 需求概述

### 1.1 背景与价值

**背景**：湖内已有 `daily_bars`、`valuation_metrics`、`margin_trading`、`index_bars` 等数据集，但没有任何「市场整体冷热」的判断入口。投资者需要一个简单的温度结论 + 仓位建议，而不是自己去拼各数据。

**业务价值**：一个「市场温度计」——告诉你现在是过冷/偏冷/中性/偏热/过热，并给出逆向的仓位建议（冷买热卖），用图给出数据依据。

**目标用户**：使用 `cne serve` 控制台的分析者 / 投资者。

### 1.2 核心功能

| 功能 | 描述 | 优先级 |
|------|------|--------|
| 温度结论 | 综合温度分(0–100) + 5 档等级（过冷/偏冷/中性/偏热/过热） | P0 |
| 仓位建议 | 逆向映射：冷→高仓位，热→持现金（几成仓 + 股/现比例） | P0 |
| 温度带图 | 历史温度走势 + 当前点标注（markArea 冷热色带） | P0 |
| 子指标依据图 | 估值分位/涨跌广度/成交额分位/融资余额分位 四条分位折线 | P0 |

### 1.3 影响范围

**新增模块**
- `src/cnequity/query/market_heat.py` —— 温度计算（读 4 数据集、算分位、合成温度）。
- `src/cnequity/serve/market_heat.py` —— 薄封装接口。
- `frontend/src/heat.js` —— 「市场热度」页面。

**修改模块**
- `src/cnequity/serve/app.py` —— 注册接口。
- `frontend/src/main.js` —— 「市场热度」导航 + 路由 + close。
- `serve/static/bundle.js` / `styles.css` —— `npm run build` 重建。

**对采集/数据的影响：零**。只读。

### 1.4 澄清记录

| 问题 | 用户答案 | 设计落地 |
|------|---------|---------|
| 市场范围 | 全 A 股 | 广度/成交额/融资按全 A；估值用全 A 中位数 |
| 仓位方向 | 逆向（冷买热卖） | 低分位=便宜=高仓位，高分位=贵=减仓持现金 |

---

## 2. 指标与温度模型

### 2.1 四个子指标（各归一化为历史分位 0–100）

| 子指标 | 数据源 | 计算 | 分位含义 |
|--------|--------|------|---------|
| 估值分位 | `valuation_metrics.pe_ttm` | 全 A 每日 **中位数**，取其过去 N 年历史分位 | 低=便宜(冷)，高=贵(热) |
| 涨跌广度 | `daily_bars` | `close > pre_close` 的股票占比，取历史分位 | 低=普跌(冷)，高=普涨(热) |
| 成交额分位 | `daily_bars.amount` | 全 A 每日总成交额，取历史分位 | 低=清淡(冷)，高=亢奋(热) |
| 融资余额分位 | `margin_trading.margin_balance` | 全 A 每日融资余额合计，取历史分位 | 低=去杠杆(冷)，高=加杠杆(热) |

> 分位法（percentile）而非绝对值阈值：不同年代的估值/成交额量级不同，分位才能跨 regime 可比。

### 2.2 温度合成

```
temperature = 0.40 * 估值分位 + 0.25 * 广度分位 + 0.20 * 成交额分位 + 0.15 * 融资分位
```

- 估值分位权重最高（40%）：长期锚、噪声最小、最贴近「贵/便宜」。
- 广度/成交额（45%）：短期情绪与交投。
- 融资（15%）：杠杆风险偏好。

### 2.3 温度等级与仓位建议（逆向）

| 温度分 | 等级 | 建议仓位 | 股/现 |
|--------|------|---------|-------|
| 0–20 | 过冷 | 8–10 成仓 | 90% 股 / 10% 现金 |
| 20–40 | 偏冷 | 5–7 成仓 | 60% 股 / 40% 现金 |
| 40–60 | 中性 | 3–5 成仓 | 40% 股 / 60% 现金 |
| 60–80 | 偏热 | 1–3 成仓 | 20% 股 / 80% 现金 |
| 80–100 | 过热 | 0–1 成仓 | 10% 股 / 90% 现金 |

> 逆向逻辑：温度低（无人问津/便宜）时逐步加仓，温度高（亢奋/贵）时减仓持现金。此为「估值温度计」经典用法，非趋势跟随。

---

## 3. 架构设计

### 3.1 整体架构

计算放 `query/market_heat.py`（可复用，与 `query/financial_metrics.py` 同层），serve 只做薄封装，前端复用 `valuationLine` 折线助手画温度带与分位线。

```mermaid
graph TD
    subgraph FRONT["前端 frontend/src"]
        NAV["main.js · navItems() + route()"]
        HEAT["heat.js · 市场热度页"]:::new
        CHART["charts.js · valuationLine 复用"]:::new
    end

    subgraph SERVE["后端 serve/（FastAPI）"]
        QRY["GET /api/market-heat"]:::new
    end

    subgraph QUERY["查询层 query/"]
        MH["market_heat.py · compute_market_heat()"]:::new
        READER["reader.load() · 既有复用"]
    end

    subgraph DATA["数据 daily_bars / valuation_metrics / margin_trading"]
        DB1["daily_bars"]
        DB2["valuation_metrics"]
        DB3["margin_trading"]
    end

    NAV --> HEAT
    HEAT -->|"查询"| QRY
    QRY --> MH
    MH --> READER
    READER --> DB1
    READER --> DB2
    READER --> DB3
    HEAT --> CHART

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 3.2 模块划分

| 模块 | 路径 | 职责 |
|------|------|------|
| 温度计算 | `query/market_heat.py` | 读 4 数据集、算 4 个分位序列、合成温度、映射等级/仓位 |
| 接口 | `serve/market_heat.py` | 参数校验 + 调 `compute_market_heat` + 返回 JSON |
| 页面 | `frontend/src/heat.js` | 温度带图 + 4 张分位折线 + 结论卡片 |
| 导航 | `frontend/src/main.js` | 「市场热度」菜单 + 路由 + close |

### 3.3 技术选型（零新增）

| 分类 | 选型 | 理由 |
|------|------|------|
| 计算 | Polars（`reader.load` + 窗口分位） | 与全项目一致；分位用 `pl.Expr.rank`/滚动窗口 |
| 图表 | echarts line + `markArea`/`markPoint` | 温度带用 markArea 上色，无需引入 GaugeChart |
| 前端 | 复用 `valuationLine` 折线助手 | 分位折线与估值页同构 |

### 3.4 设计决策记录

| 编号 | 决策 | 理由 |
|------|------|------|
| ADR-001 | 用**分位法**归一化，不用绝对阈值 | 跨时代量级不可比；分位是「相对历史位置」，抗 regime 漂移 |
| ADR-002 | 合成权重 估值40/广度25/成交额20/融资15 | 估值是长期锚、最稳；其余是短中期情绪/杠杆 |
| ADR-003 | 逆向仓位映射 | 用户确认冷买热卖 |
| ADR-004 | 温度带用 `markArea`，不新增 GaugeChart | echarts 已注册 LineChart；markArea 即可画冷热色带 + 当前点 |

---

## 4. 接口设计

### 4.1 GET /api/market-heat

**用途**：返回当前温度结论 + 仓位建议 + 各子指标历史分位序列（供图）。

**请求**：
```
GET /api/market-heat?days=1250
```

**参数**：`days`（可选，默认 1250 ≈ 5 年交易日，用于分位计算的历史窗口）。

**响应**：
```json
{
  "as_of": "2026-12-05",
  "temperature": 62.5,
  "level": "偏热",
  "suggestion": {"position": "1-3成仓", "stock_ratio": 0.2, "cash_ratio": 0.8, "advice": "逢高减仓"},
  "series": {
    "temperature": [{"x": "2021-01-04", "y": 38.0}, "..."],
    "valuation_percentile": [{"x": "2021-01-04", "y": 55.2}, "..."],
    "breadth_percentile":   [{"x": "2021-01-04", "y": 60.1}, "..."],
    "turnover_percentile":  [{"x": "2021-01-04", "y": 48.3}, "..."],
    "margin_percentile":    [{"x": "2021-01-04", "y": 70.4}, "..."]
  }
}
```

**实现**：`compute_market_heat(config, days)` → 读三数据集（daily_bars / valuation_metrics / margin_trading）→ 每日算 4 个分位 → 加权合成温度 → 映射等级/仓位 → 返回。

---

## 5. 图表设计

### 5.1 温度计主图

历史温度走势折线 + 当前点：
- `markArea`：5 条横向色带（过冷/偏冷/中性/偏热/过热，用 `--cell-covered/--series-N/--stale/--cell-gap` 等 token 的浅色）。
- `markPoint`：当前温度点，tooltip 显示「温度分 + 等级 + 建议仓位」。
- 数据轴：温度 0–100。

### 5.2 四张子指标分位折线

复用 `valuationLine`，每条折线一个子指标的历史分位（0–100），展示「为什么现在偏热/偏冷」。

### 5.3 结论卡片

页面顶部：温度分、等级徽章、仓位建议（几成仓 + 股/现比例 + 一句话建议）。

---

## 6. 非功能需求

| 维度 | 要求 | 手段 |
|------|------|------|
| 只读安全 | 不写数据 | 复用鉴权中间件；仅 GET |
| 性能 | 一次评估 < 数秒 | 三数据集按 `days` 窗口读取；分位计算在内存 Polars |
| 可用性 | 空态可见 | 某数据集未回填时该分位标注「数据不足」而非崩溃 |
| 可维护 | 权重/阈值集中可调 | 权重与分档集中为模块常量 |

---

## 7. 风险点与待确认项

| 风险 | 等级 | 应对 |
|------|------|------|
| `valuation_metrics` partial backfill 影响估值中位数 | 中 | 用全 A **中位数**（对缺失不敏感）；不足阈值时降权或标注 |
| 分位窗口 `days` 覆盖不足（早期无数据） | 低 | 分位只在有足够样本时计算，否则 null |
| 「几成仓」属参考建议非投资承诺 | 高 | 页面显著标注「仅供参考，不构成投资建议」 |
| 全 A 成交额/融资需全市场聚合，`daily_bars` 读取较大 | 中 | 只读 `close/pre_close/amount` 三列 + 窗口过滤 |

**已澄清**：全 A 股；逆向（冷买热卖）。

**待确认**：无。

---

## 8. 常见问题与故障排查

| 问题 | 原因 | 解决 |
|------|------|------|
| 某分位线缺失 | 对应数据集未回填/窗口内样本不足 | 标注「数据不足」，回填后再看 |
| 温度分与直觉不符 | 分位是「相对历史」而非绝对值 | 看子指标图理解权重贡献 |
| 页面空白/无「市场热度」菜单 | 改了 main.js 未重建 | `cd frontend && npm run build` |

---

## 9. 开发排期

| 阶段 | 任务 | 交付物 |
|------|------|--------|
| 计算 | `query/market_heat.py`（分位 + 合成 + 映射） | 可单测的纯函数 |
| 接口 | `serve/market_heat.py` + 路由 | 可 curl 的端点 |
| 前端 | `heat.js` + `main.js` + 图表 + 构建 | 可交互页面 |
| 验证 | 全 A 实际跑一遍 + 目检温度带 | 手工验证 |

---

## 10. 设计自检清单

### 一致性 ✅
- [x] 接口风格对齐 `/api/valuation`、`/api/financial-metrics`（GET + 只读）
- [x] 前端模块对齐 `compare.js`/`valuation.js`（render/close、`tr()`、复用 `valuationLine`）
- [x] 计算复用 `reader.load` + Polars，不另造读取路径

### 完整性 ✅
- [x] 覆盖温度结论 + 仓位建议 + 数据依据图
- [x] 4 个子指标均有数据源与分位定义
- [x] 异常/数据不足/回填缺口已处理

### 可行性 ✅
- [x] 纯只读、无存储变更、无新依赖
- [x] 仅用已注册的 LineChart + markArea，无需新图表类型
- [x] 图表（mermaid）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无
