# 目录结构与分层约定

> 本项目实际使用的代码组织方式。新增代码前先在这里找到落点，不要凭习惯新建目录。

---

## 1. 两层架构

CNEquity 的代码明确分为两层（见 `docs/zh/architecture/overview.md:29`）：

| 层 | 路径 | 职责 | 约束 |
|---|---|---|---|
| 市场无关的湖引擎 | `src/equitylake_core/` | 湖目录、写入、覆盖台账、规划器、锁 | **不得出现任何 A 股/厂商/数据集名称** |
| A 股市场层 | `src/cnequity/` | 数据集契约、来源适配器、调度、质量、查询语义、CLI | 通过 `domain/datasets.py` 向核心声明数据集 |

`equitylake_core` 只依赖 `duckdb`、`polars`、`pyarrow`（`src/equitylake_core/pyproject.toml`），可以被另一个市场复用。`cnequity` 通过注册表把市场知识交给核心，核心不反向引用市场包。

---

## 2. 目录布局

```
src/
├── equitylake_core/            # 市场无关：catalog / lake / lock / plan / read / write / coverage / source / spec
└── cnequity/
    ├── cli/                    # 命令层：main.py 入口，_root.py 命令组，*_cmds.py 按使用场景分组
    ├── config/                 # loader.py、errors.py、layers.py、templates/、bootstrap.py
    ├── domain/                 # 纯领域：datasets.py、schemas.py、symbols.py、partitions.py、pit.py、findings.py
    ├── sources/                # 厂商传输层：tdx.py、eastmoney_*、sina.py、ths*.py、tushare.py、cninfo.py
    ├── datasets/<dataset>/     # 每个数据集一个包，按来源拆模块（tdx.py / baostock.py / source.py）
    ├── steps/                  # 已注册流水线步骤；导入即注册，按领域分组（bars/、fundamental 等）
    ├── orchestrator/           # engine.py、registry.py、init_phases.py、outcomes.py、deps.py、worker_pool.py
    ├── storage/                # StagingWriter、LakeWrite、revisions、snapshots、coverage、parquet
    ├── quality/                # audit、各类 checks、gate、publication
    ├── derive/                 # 派生数据集：复权因子、行业指数、停牌历史、Greeks 等
    ├── query/                  # 读语义：load()/scan()、DuckDB 视图、parquet 扫描
    ├── diagnostics/            # doctor、preflight、source_health、metrics
    ├── ops/、research/、compliance/、mcp_server/、serve/、locale/
    └── i18n.py、progress.py、run_scope.py、file_lock.py、terminal_log.py 等根级工具

tests/
├── unit/                       # 快速、默认不联网；与模块同名的 test_<主题>.py
├── integration/                # 端到端流水线
└── fixtures/                   # 真实响应样本、源契约样本

scripts/dev/                    # 开发工具：ruff、slow_tests、i18n_catalog、doc_translations、sync_docs
docs/zh/                        # 中文文档是源；docs/en/ 是翻译
contracts/                      # 版本化数据集契约（发布治理）
configs/                        # 示例 / demo 配置
```

---

## 3. 各层职责与落点

### 3.1 CLI（`cnequity/cli/`）

- `main.py:15-33` 导入 `cnequity.steps` 与所有 `*_cmds` 模块——**导入即注册命令**。
- 命令按“用户正在做什么”拆分：`setup_cmds`（init/config/doctor）、`run_cmds`、`backfill_cmds`、`quality_cmds`、`maintain_cmds`、`schedule_cmds` 等。
- 共享选项、配置解析放在 `_shared.py`；命令组定义在 `_root.py`。
- **CLI 只做参数解析、调用引擎、渲染输出**，不实现数据采集逻辑。

### 3.2 领域层（`cnequity/domain/`）

纯策略与数据契约，不发起网络请求：

- `datasets.py`：`DatasetSpec` 注册表（主键、分区、层级、支持档位、历史模式）。文件头明确写出新增数据集的三个落点。
- `schemas.py`：Polars dtype 与主键（`DATASET_SCHEMAS`）。
- `symbols.py`、`partitions.py`、`pit.py`、`findings.py`、`market_time.py` 等：可复用的领域规则。

### 3.3 数据源传输层（`cnequity/sources/`）

- 一个上游/协议一个模块：`tdx.py`（核心 source 协议）、`eastmoney_client.py`、`sina.py`、`ths.py`、`tushare.py`、`cninfo.py`。
- 负责连接、限速、重试、响应解析的**公共部分**。
- 数据集专属的解析/归一化放在 `datasets/<dataset>/`，不要塞进 `sources/`。

### 3.4 数据集适配器（`cnequity/datasets/<dataset>/`）

- 每个数据集一个包；按来源拆文件，例如 `daily_bars/tdx.py`、`daily_bars/baostock_history.py`。
- 走核心 source 协议的适配器通常命名为 `source.py`（如 `index_bars/source.py`）。
- 适配器输入参数化（窗口、符号、限速），输出 Polars DataFrame；不直接写湖。

### 3.5 流水线步骤（`cnequity/steps/`）

- 通过 `@register_step("name", group=..., depends_on=[...], input_datasets=..., outputs=...)` 注册（`orchestrator/registry.py:51`）。
- 函数签名固定：`step_x(config, trade_date, run_id, context) -> dict`。
- 结果写临时目录（`StagingWriter`），**不直接发布**；发布由 `compact`/`LakeWrite` 完成。
- 大主题拆包：`steps/bars/` 内部再按 `daily`、`finish`、`bar_scope`、`index_history` 拆分（见 `steps/bars/__init__.py` 的说明）。

### 3.6 编排（`cnequity/orchestrator/`）

- `engine.py`：`JobEngine.run_job` / `run_init_phases`，按 wave/phase 执行。
- `registry.py`：步骤注册表，重复注册会抛 `DuplicateStepError`。
- `outcomes.py`：状态词汇、`StepResult`、异常到 `reason_code` 的映射。
- `init_phases.py`：建湖阶段与步骤顺序。
- `deps.py`、`worker_pool.py`、`manifest.py`、`run_lock.py`。

### 3.7 存储（`cnequity/storage/`）

- `StagingWriter`（`storage/parquet.py:144`）：校验 + 原子写 + 封条。
- `LakeWrite`（`storage/lake_write.py:566`）：一次运行的检出、合并、提交。
- `revisions.py`、`snapshots.py`、`coverage.py`、`parquet.py`、`layout.py`。
- 所有发布必须经过这里，**禁止手写 `curated/` 或 `derived/` 下的 Parquet**。

### 3.8 质量与派生

- `quality/`：`audit.py`、各类 `*_checks.py`、`gate.py`、`publication.py`。
- `derive/`：从一个或多个已发布数据集计算派生数据集（复权因子、行业指数、停牌历史等）。

---

## 4. 依赖方向（有测试强制）

1. **分层棘轮**：`tests/unit/test_import_layers.py` 给每个模块排名，只允许导入更低层；`tests/unit/import_layer_baseline.txt` 是当前违规白名单，**只能减少不能增加**。新增向上导入会失败。
2. **核心边界**：`tests/unit/test_core_boundary.py` 禁止 `equitylake_core` / `storage` 等核心模块在字符串里出现数据集名、厂商标识，或导入适配器/步骤/派生。
3. **只读层不得导入采集层**：`tests/unit/test_architecture_boundaries.py` 禁止 `query/`、`quality/` 导入 `cnequity.steps`。

新增跨层调用前，先看这三个测试和 `core_boundary_baseline.txt` / `import_layer_baseline.txt`。

---

## 5. 命名约定

| 对象 | 约定 | 例子 |
|---|---|---|
| 数据集键 | snake_case，与目录同名 | `daily_bars`、`corporate_actions` |
| 适配器模块 | 按厂商/协议命名 | `daily_bars/tdx.py`、`daily_bars/baostock_history.py` |
| 核心协议适配器 | `source.py` | `index_bars/source.py` |
| 步骤函数 | `step_<step_name>` | `step_instruments`、`step_daily_bars` |
| 步骤注册名 | 通常等于数据集名 | `"daily_bars"`、`"trading_status_derive"` |
| 测试 | `test_<主题>.py`，函数名描述行为 | `test_architecture_boundaries.py` |
| 模块私有 | 下划线前缀 | `_runner.py`、`_lazy.py` |

- Python 文件统一 `from __future__ import annotations`。
- 公共 API 通过包 `__init__.py` 有选择地导出；私有 helper 不 re-export（见 `steps/bars/__init__.py` 的说明）。

---

## 6. 新增一个数据集要改哪里

`domain/datasets.py:9-11` 明确写出三步：

1. 在 `domain/datasets.py` 的 `DATASETS` 增加一条 `DatasetSpec`；
2. 在 `domain/schemas.py` 增加 schema 与主键；
3. 注册一个步骤（`steps/` 下），并在 `steps/__init__.py` 的导入列表里出现。

另外通常还需要：来源适配器（`datasets/<dataset>/`）、`test_dataset_registry.py` 会检查注册表与 schema 同步、必要时更新 `contracts/` 与文档。

---

## 7. 常见错误

- 在 `query/` 或 `quality/` 里 `import cnequity.steps`——架构测试会失败。
- 在 `equitylake_core` 里写 `if dataset == "daily_bars"`——核心边界测试会失败。
- 把厂商解析逻辑放进 `sources/` 而不是 `datasets/<dataset>/`。
- 新建一个顶层目录放“临时工具”；先找现有层（`domain`、`storage`、`diagnostics`）。
- 手写 `curated/` / `derived/` 下的 Parquet 来“快速修数据”。
- 新增数据集只改注册表，忘了 schema/主键或步骤注册。
