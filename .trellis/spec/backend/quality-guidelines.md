# 质量与测试约定

> 本项目的“通过”不是“能跑”，而是：静态检查、单元/集成测试、架构边界、文档 i18n、数据集契约全部一致。
> 提交前至少跑 ruff 与快速单元测试；CI 还会覆盖多 Python/OS、契约和生成物。

---

## 1. 静态检查

- **ruff**（`pyproject.toml:189-236`）：
  - `line-length = 100`，`target-version = "py310"`
  - `select = ["E", "F", "I", "UP", "B", "W"]`，忽略 `E501`
  - 格式用 `ruff format`；版本锁定在 `ruff>=0.15,<0.16`
- **pre-commit**（`.pre-commit-config.yaml`）：
  - `ruff-check --fix`、`ruff-format`
  - `gitleaks`：提交前扫描密钥
  - `doc-translations`：`docs/en` 不能落后于 `docs/zh`
  - pre-push：`scripts/dev/pre_push.sh` 跑快速单元测试
- 安装一次：

```bash
pip install pre-commit && pre-commit install --hook-type pre-commit --hook-type pre-push
```

- 提交前至少：

```bash
ruff check .
ruff format --check .
```

> 注意：vendored TDX 线协议代码（`sources/tdx_protocol/_wire/` 多数文件）在 ruff `extend-exclude` + `force-exclude = true` 中，不要格式化它们。

---

## 2. 测试分层与命令

- 配置在 `pyproject.toml:238-261`：
  - 默认 `-m 'not network'`，随机顺序关闭（PR 固定顺序，便于读失败）
  - `timeout = 120`，`timeout_method = "thread"`
  - markers：`integration`、`network`
- 目录：
  - `tests/unit/`：快速、默认不联网；命名 `test_<主题>.py`
  - `tests/integration/`：完整流水线
  - `tests/fixtures/`：真实响应样本、源契约样本
- 常用：

```bash
pytest tests/unit -q
pytest tests/unit -q -n auto            # 并行
CNE_SKIP_SLOW=1 pytest tests/unit -q    # 跳过慢测（pre-push 默认）
pytest -m network                       # 显式联网测试
```

- `tests/slow_tests.txt` 列出留给 CI 的慢测；`scripts/dev/pre_push_workers.py` 根据内存决定并发。

---

## 3. 架构约束测试（改代码前必读）

| 测试 | 约束 |
|---|---|
| `tests/unit/test_import_layers.py` | 只允许导入更低层；`import_layer_baseline.txt` 只能缩小 |
| `tests/unit/test_core_boundary.py` | 核心模块不得出现数据集/厂商字符串，不得导入适配器/步骤；`core_boundary_baseline.txt` 只能缩小 |
| `tests/unit/test_architecture_boundaries.py` | `query/`、`quality/` 不得导入 `cnequity.steps` |
| `tests/unit/test_dataset_registry.py` | `DATASETS` 与 `DATASET_SCHEMAS` 保持同步 |
| `tests/unit/test_step_result_contract.py` | `PARTIAL_FAILURE_KEYS` / `COMPLETION_FLAGS` 完整 |
| `tests/unit/test_public_package_boundary.py` / `test_init_data_boundary.py` | 公共包边界 |
| `tests/unit/test_docs_i18n.py` | 中英文档页面/导航一一对应，互不链接，英文页不含大段中文 |
| `tests/unit/test_i18n_catalog.py` | 所有标记文案都有翻译、占位符一致、`.mo` 与 `.po` 一致 |

新增向上导入、在核心层写数据集名、或让 `query` 依赖采集，都会让这些测试失败。

---

## 4. 文档 i18n

- `docs/zh/` 是源；`docs/en/` 是翻译。两边页面、导航必须一一对应。
- 改中文页后，英文页会因 digest 变化被判“过期”（`scripts/dev/doc_translations.py`）：

```bash
python scripts/dev/doc_translations.py                 # 列出过期页面
python scripts/dev/doc_translations.py --mark <page>   # 更新翻译后标记
```

- 生成物（数据集目录、schema 表）由 `scripts/dev/sync_docs.py` 同步；CI 会 `--check`。

---

## 5. 代码 i18n

- 面向人的文案用 `cnequity.i18n` 的 `_()` / `N_()`；新增文案后：

```bash
python scripts/dev/i18n_catalog.py update    # 添加新消息、删除失效消息
python scripts/dev/i18n_catalog.py compile   # 重新生成 .mo
python scripts/dev/i18n_catalog.py           # 检查；有问题退出 1
```

- 提交 `.po` 与 `.mo` 两者；Babel 只用于开发（dev 依赖组）。

---

## 6. 代码风格

- 每个模块 `from __future__ import annotations`。
- 类型注解优先；公共函数写清返回类型。
- 数据容器优先 `@dataclass(frozen=True)`（如 `BackfillWindow`、`RunFlags`，见 `run_scope.py`）。
- 注释解释 **为什么**，不是复述代码；复杂决策写清背景与反例。
- 不引入未使用依赖；不扩大公共 API（`__init__.py` 有选择地导出）。
- 不添加超出任务范围的重构/抽象。

---

## 7. 测试写法

- 优先单测纯函数与已抽出的 helper；集成测试覆盖跨层流水线。
- 用 `tmp_path` 建临时湖；用 `tests/catalog_seed.py` + `settle` fixture 模拟已发布数据。
- 默认不联网；联网测试加 `@pytest.mark.network`。
- 确定性：固定时间用注入/`trade_date`，不要依赖当前时钟或随机顺序。
- 不 `time.sleep` 等结果；用事件/条件。
- 测试名描述行为（`test_query_and_quality_do_not_import_steps`），而不是 `test_1`。
- 修改一个常量/字段时，先在仓库里搜索所有引用（见 `.trellis/spec/guides/index.md` 的 Pre-Modification Rule）。

---

## 8. 提交前检查清单

- [ ] `ruff check .` 与 `ruff format --check .` 通过
- [ ] `pytest tests/unit -q` 通过（或 `scripts/dev/pre_push.sh`）
- [ ] 新增/修改数据集：注册表 + schema/主键 + 步骤注册三处齐全
- [ ] 数据写入经过 `StagingWriter` / `LakeWrite`，没有直写 curated/derived
- [ ] 新文案已进 `.po` 并编译 `.mo`
- [ ] 改了 `docs/zh` 则同步/标记 `docs/en`
- [ ] 没有新增向上导入或核心层市场知识
- [ ] 没有提交密钥；gitleaks 通过

---

## 9. 禁止事项与常见错误

**禁止**

- 跳过 pre-commit（`--no-verify`）绕过质量门。
- 在 `query/` 或 `quality/` 导入采集步骤。
- 在 `equitylake_core` 写数据集名/厂商名。
- 直接写 `curated/` / `derived/` 下的文件。
- 用网络/真实时钟让测试不稳定。
- 提交未编译的 `.mo` 或缺失的翻译。
- 格式化 vendored `_wire` 代码。

**常见错误**

- 新增数据集只改一处，`test_dataset_registry.py` 失败。
- 新增 `failed_*` 结果键却没登记到 `PARTIAL_FAILURE_KEYS`。
- 改了中文文档但没标记英文翻译，pre-commit / CI 变红。
- 新增用户可见文案没更新 catalog，`test_i18n_catalog.py` 失败。
- 用 `pytest -n auto` 跑依赖共享状态的测试。
- 只在 Linux 验证，忽略 Windows 文件锁/路径差异（CI 覆盖）。
