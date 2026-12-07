# 后端开发规范（Backend Development Guidelines）

> 本项目（CNEquity：A 股本地数据湖）的真实开发约定。
> 这些文件记录**代码实际怎么做**，供 AI 子 agent 与新人直接套用；不要写成理想化的规范。

---

## 适用范围

本目录面向 `src/equitylake_core` 与 `src/cnequity` 的后端代码，以及 `tests/`、`scripts/dev/` 的相关约定。
前端（`frontend/`、`serve/static/`）不在本规范范围内。

---

## 规范索引

| 文件 | 内容 | 状态 |
|---|---|---|
| [目录结构与分层](./directory-structure.md) | 两层架构、各包职责、落点、依赖方向、命名 | 已完成 |
| [数据存储与湖目录](./database-guidelines.md) | DuckLake/Parquet/SQLite、写入路径、分区、修订、覆盖台账 | 已完成 |
| [错误处理](./error-handling.md) | 异常类型与 `reason_code`、`StepResult`、分级失败、重试、findings | 已完成 |
| [日志与用户输出](./logging-guidelines.md) | 日志级别、进度/心跳、i18n 分流、敏感信息 | 已完成 |
| [质量与测试](./quality-guidelines.md) | ruff/pre-commit、pytest、架构约束测试、文档与代码 i18n | 已完成 |

---

## 项目级参考资料

| 文档 | 内容 |
|---|---|
| [CNEquity 架构与数据分层处理流程](../../../docs/tech-design/tech-design-cnequity-architecture-20261204.md) | 项目目标、两层架构、L0–L9 数据分层、采集/发布流程、质量体系、扩展点、新人上手路径 |

> 新人建议先读架构文档，再回到本目录看具体编码约定。

---

## 开发前检查清单（Pre-Development Checklist）

- [ ] 先读 [目录结构](./directory-structure.md)，确认改动落在正确的层（domain / sources / datasets / steps / storage / query）。
- [ ] 涉及持久化：读 [数据存储](./database-guidelines.md)，确认走 `StagingWriter` / `LakeWrite`，不直写 `curated/`、`derived/`。
- [ ] 涉及失败/降级：读 [错误处理](./error-handling.md)，用类型或 `reason_code` 分类，不靠错误文本。
- [ ] 涉及日志/用户文案：读 [日志](./logging-guidelines.md)，区分日志（英文可解析）与 i18n 文案（`_`/`N_`）。
- [ ] 新增数据集：`domain/datasets.py` + `domain/schemas.py` + 一个已注册步骤，三处齐全。
- [ ] 新增跨层调用：先确认 `test_import_layers.py`、`test_core_boundary.py`、`test_architecture_boundaries.py` 不会失败。
- [ ] 修改常量/字段：先全仓搜索引用（Pre-Modification Rule，见 `../guides/index.md`）。

---

## 质量检查（Quality Check）

提交前至少：

```bash
ruff check .
ruff format --check .
pytest tests/unit -q
```

并确认：

- [ ] 没有新增向上导入或核心层市场知识。
- [ ] 数据集注册表与 schema/主键同步（`test_dataset_registry.py`）。
- [ ] 新文案已更新 `cnequity.po` 并编译 `.mo`。
- [ ] 改了 `docs/zh` 则同步或标记 `docs/en`。
- [ ] 未提交密钥（gitleaks 通过）。
- [ ] 数据写入经过校验与暂存/发布路径。

详见 [质量与测试](./quality-guidelines.md)。

---

## 语言约定

- 规范正文使用**中文**，便于团队阅读。
- 代码标识符、路径、命令、日志源文本、状态值、`reason_code` 保持**英文**，不要翻译——程序与测试会解析它们。
