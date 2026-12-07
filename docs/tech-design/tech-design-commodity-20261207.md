# 后台「大宗」菜单技术设计文档

---
**文档元信息**
- 需求名称：大宗商品价格与趋势（价格折线 + 均线 + 趋势结论）
- PRD 来源：对话输入
- 生成时间：2026-12-07
- 项目路径：D:\code\cbkk\CNEquity
- 技术栈：Python 3.11+ / FastAPI（`cne serve`）/ 原生 JS + esbuild + echarts / Polars
- 模板类型：标准模板
- 澄清记录：2（趋势模型、品种覆盖）
---

## 目录
- [1. 需求概述](#1-需求概述)
- [2. 趋势模型](#2-趋势模型)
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

**背景**：`commodity_bars` 数据集存有主连期货日线（OHLC + 成交量 + 持仓量），湖内已回填 **16 个品种**（黄金/铜/原油/螺纹钢等，2020-01 ~ 2026-12）。但控制台没有大宗商品的价格/趋势查看入口。

**业务价值**：用户按名称选一个品种，选时间窗口，一眼看到价格走势 + 均线 + 「当前是上行还是下行」的结论，快速判断趋势。

**目标用户**：使用 `cne serve` 控制台的分析者。

### 1.2 核心功能

| 功能 | 描述 | 优先级 |
|------|------|--------|
| 品种选择 | 按中文名/代码搜索品种（复用 `commodity_bars.name`） | P0 |
| 时间范围 | 单选：过去 1 年 / 3 年 / 5 年 / 10 年 | P0 |
| 价格图 | 价格折线 + MA20 / MA60 均线叠加 | P0 |
| 趋势结论 | 上行 / 下行 / 震荡 + 历史分位 + 近20/60日涨跌幅 | P0 |

### 1.3 影响范围

**新增模块**
- `src/cnequity/query/commodity.py` —— 品种列表/搜索 + 价格序列 + MA + 趋势计算。
- `src/cnequity/serve/commodity.py` —— 薄封装接口。
- `frontend/src/commodity.js` —— 「大宗」页面。

**修改模块**
- `src/cnequity/serve/app.py` —— 注册接口。
- `frontend/src/main.js` —— 「大宗」导航 + 路由 + close。
- `serve/static/bundle.js` / `styles.css` —— `npm run build` 重建。

**对采集/数据的影响：零**。只读。

### 1.4 澄清记录

| 问题 | 用户答案 | 设计落地 |
|------|---------|---------|
| 趋势判断 | 均线 + 分位 + 动量 | MA20/60 + 历史分位 + 近20/60日涨跌幅 |
| 品种覆盖 | 先用现有 16 个 | 搜索对现有 16 个生效；纯碱/生猪后续回填后自动出现 |

---

## 2. 趋势模型

### 2.1 指标

| 指标 | 计算 | 用途 |
|------|------|------|
| `close` | 收盘价序列 | 主图 |
| `MA20` | 收盘价 20 日滚动均线 | 短趋势 |
| `MA60` | 收盘价 60 日滚动均线 | 中趋势 |
| 分位 | 当前价在所选窗口内的历史分位（rank/n×100） | 相对高低 |
| 动量 | 近 20 日 / 60 日涨跌幅 | 近期强弱 |

### 2.2 趋势判定

| 条件 | 结论 |
|------|------|
| `close > MA20 > MA60`（多头排列） | 上行 |
| `close < MA20 < MA60`（空头排列） | 下行 |
| 其余（均线纠缠/交叉） | 震荡 |

### 2.3 结论卡片

页面顶部展示：`趋势方向`、`当前价`、`分位`、`近20日 / 近60日涨跌幅`，一句话总结（如「处于过去5年 82% 分位，多头排列」）。

---

## 3. 架构设计

### 3.1 整体架构

计算放 `query/commodity.py`（可复用），serve 薄封装，前端复用 `valuationLine` 折线助手画价格+均线。

```mermaid
graph TD
    subgraph FRONT["前端 frontend/src"]
        NAV["main.js · navItems() + route()"]
        COM["commodity.js · 大宗页"]:::new
        CHART["charts.js · valuationLine 复用"]:::new
    end

    subgraph SERVE["后端 serve/（FastAPI）"]
        SRCH["GET /api/commodities/search"]:::new
        QRY["GET /api/commodity"]:::new
    end

    subgraph QUERY["查询层 query/"]
        CQ["commodity.py · 品种/价格/均线/趋势"]:::new
        READER["reader.load('commodity_bars')"]
    end

    NAV --> COM
    COM -->|"名称搜索"| SRCH
    COM -->|"价格+趋势"| QRY
    SRCH --> CQ
    QRY --> CQ
    CQ --> READER

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

### 3.2 模块划分

| 模块 | 路径 | 职责 |
|------|------|------|
| 计算 | `query/commodity.py` | 品种搜索 + 价格序列 + MA20/60 + 趋势/分位/动量 |
| 接口 | `serve/commodity.py` | 参数校验 + 返回 JSON |
| 页面 | `frontend/src/commodity.js` | 品种搜索 + 时间单选 + 结论卡片 + 价格图 |
| 导航 | `frontend/src/main.js` | 「大宗」菜单 + 路由 + close |

### 3.3 技术选型（零新增）

| 分类 | 选型 | 理由 |
|------|------|------|
| 计算 | Polars `rolling_mean` | 均线窗口函数，与全项目一致 |
| 图表 | echarts line + 多序列 | 复用 `valuationLine`（close/MA20/MA60 三条线） |
| 品种搜索 | `commodity_bars.name/symbol` 过滤 | 与 `instruments` 搜索同构 |

### 3.4 设计决策记录

| 编号 | 决策 | 理由 |
|------|------|------|
| ADR-001 | 趋势用 MA20/60 排列关系（多头/空头/震荡） | 简单、直观、经典均线系统 |
| ADR-002 | 计算放 query 层、图表复用 `valuationLine` | 与市场热度/估值同构，少写代码 |
| ADR-003 | 分位 + 涨跌幅辅助结论，不只给方向 | 避免「方向」脱离「相对位置」误导 |

---

## 4. 接口设计

### 4.1 接口总览

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/commodities/search?q=` | 名称/代码搜索品种 |
| GET | `/api/commodity?symbol=&days=` | 价格序列 + 均线 + 趋势结论 |

### 4.2 GET /api/commodities/search

**响应**：
```json
{"commodities": [{"symbol": "AU0.SHF", "name": "黄金", "exchange": "SHF"}]}
```

### 4.3 GET /api/commodity

**请求**：`GET /api/commodity?symbol=AU0.SHF&days=1250`

**响应**：
```json
{
  "symbol": "AU0.SHF", "name": "黄金", "as_of": "2026-12-04",
  "close": 620.5, "trend": "up", "percentile": 82.3,
  "chg_20d": 0.05, "chg_60d": 0.12,
  "series": {
    "close": [["2020-01-02", 350.0], "..."],
    "ma20": [["2020-01-02", null], "..."],
    "ma60": [["2020-01-02", null], "..."]
  }
}
```

**实现**：`load("commodity_bars", symbols=[symbol], start, end)` → 按 trade_date 排序 → `close.rolling_mean(20/60)` → 末行判趋势/分位/涨跌幅 → 返回。

---

## 5. 图表设计

- **结论卡片**：趋势徽章（上行红/下行绿/震荡灰）+ 当前价 + 分位 + 近20/60日涨跌幅。
- **价格主图**：`valuationLine` 三条线（close / MA20 / MA60），颜色 `--series-1/2/3`，tooltip 显示日期+价格。
- 时间单选：过去 1/3/5/10 年（映射 days=250/750/1250/2500）。

---

## 6. 非功能需求

| 维度 | 要求 | 手段 |
|------|------|------|
| 只读安全 | 不写数据 | 复用鉴权中间件；仅 GET |
| 性能 | 单品种 10 年 < 数百 ms | 单 symbol 读取 + Polars 滚动均线 |
| 可用性 | 空态可见 | 品种无数据时提示 |

---

## 7. 风险点与待确认项

| 风险 | 等级 | 应对 |
|------|------|------|
| 数据覆盖仅 2020 起，「过去10年」实际只有 ~6 年 | 中 | 前端按实际数据范围绘制，不虚构；分位在真实窗口内计算 |
| 纯碱/生猪等不在湖内 | 中 | 名称搜索对现有 16 个生效；需回填才出现 |
| 主连合约换月有跳空（展期） | 低 | 主连已是「主连」口径，跳空属正常；如需连续复权另议 |

**已澄清**：均线+分位+动量；先用现有 16 个品种。

**待确认**：无。

---

## 8. 常见问题与故障排查

| 问题 | 原因 | 解决 |
|------|------|------|
| 搜「纯碱/猪肉」无结果 | 未回填 | `cne backfill commodity_bars --symbols SA0.ZCE,LH0.DCE` |
| 「过去10年」图只有 ~6 年 | 数据自 2020 起 | 属数据覆盖边界 |
| 主图均线前段为空 | rolling 窗口不足 | 属预期，均线从第 20/60 根起有值 |

---

## 9. 开发排期

| 阶段 | 任务 | 交付物 |
|------|------|--------|
| 计算 | `query/commodity.py`（搜索 + 序列 + 均线 + 趋势） | 可单测纯函数 |
| 接口 | `serve/commodity.py` + 路由 | 可 curl 端点 |
| 前端 | `commodity.js` + `main.js` + 构建 | 可交互页面 |
| 验证 | 黄金/原油实测趋势判断 | 手工验证 |

---

## 10. 设计自检清单

### 一致性 ✅
- [x] 接口风格对齐 `/api/instruments/search`、`/api/valuation`（GET + 只读）
- [x] 前端模块对齐 `valuation.js`（render/close、`tr()`、复用 `valuationLine`）
- [x] 计算复用 `reader.load("commodity_bars")`

### 完整性 ✅
- [x] 覆盖品种搜索 + 时间单选 + 价格图 + 趋势结论
- [x] 趋势模型（均线/分位/动量）有明确定义
- [x] 数据覆盖边界（2020 起、16 品种）已处理

### 可行性 ✅
- [x] 纯只读、无存储变更、无新依赖
- [x] 复用已注册 LineChart 与 `valuationLine`
- [x] 图表（mermaid）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无
