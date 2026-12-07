# CNEquity 本地分支跟随上游升级操作手册

本手册记录「本地扩展持续跟随上游 `rootSunc/CNEquity` 演进、但不提交到上游」的标准做法。目标：每次上游发新版本（如 0.27.0 → 0.28.0）时，把本地功能分支无损地 rebase 到新版本上。

## 0. 核心思想

- `main`：**只做上游镜像**，不叠加任何本地改动，随上游走。
- `feature-query-yoy-qoq`：承载本地扩展（`financial_metrics` 等）。
- 每次上游升级：拉取 → `main` 重置到上游 → 功能分支 `rebase main` → 解决冲突 → 强推回自己的 fork。

## 1. 远程与分支（一次性，已就绪，供核对）

```bash
git remote -v
# origin    https://github.com/tfnick/CNEquity.git     ← 你的 fork（可推）
# upstream  https://github.com/rootSunc/CNEquity.git   ← 官方上游（只 fetch，永不 push）
```

分支：

| 分支 | 用途 |
|---|---|
| `main` | 上游镜像（跟随 `upstream/main`） |
| `feature-query-yoy-qoq` | 本地功能分支（rebase 到 `main` 之上） |

## 2. 本地改动清单（冲突只会发生在「修改上游文件」这几处）

**新增文件（rebase 时永不冲突）**
- `src/cnequity/query/financial_metrics.py`
- `tests/unit/test_financial_metrics.py`
- `docs/tech-design/tech-design-financial-metrics-20261207.md`
- `mcp_query_cne/**`（本地分析笔记）

**修改过的上游文件（rebase 时唯一可能冲突的 3 处）**
- `src/cnequity/query/__init__.py`（+2 行：`import load_financial_metrics` + `__all__`）
- `src/cnequity/mcp_server/tools.py`（+1 个 `query_financial_metrics` 函数）
- `src/cnequity/mcp_server/catalog.py`（+1 个工具登记项）

> 原则：只做「加法式」改动，不改删上游原有逻辑，冲突会很少且很小。

## 3. 每次升级的标准步骤（通用配方）

以「上游从当前版本升级到下一版」为例（下文 `<新版>` 指 `upstream/main` 或 `upstream/vX.Y.Z`）。

**分支流转一览**：

| Step | 操作 | 所在分支 |
|---|---|---|
| 0 | 拉取上游 | 任意（只更新远程引用，不碰工作区） |
| 1 | 预检冲突 | 任意（只读 diff） |
| 2 | 重置 `main` | `main` |
| 3 | rebase 功能分支 | `feature-query-yoy-qoq` |
| 4 | 解决冲突 | `feature-query-yoy-qoq`（rebase 进行中） |
| 5 | 验证 | `feature-query-yoy-qoq` |
| 6 | 强推 fork | `feature-query-yoy-qoq` |

### Step 0：拉取上游　📍 当前分支：任意

```bash
git fetch upstream --tags
git log main..upstream/main --oneline      # 看上游新增了哪些提交
```

### Step 1：预检——看上游是否动过你改的 3 个文件（决定会不会冲突）　📍 当前分支：任意

```bash
git diff main..upstream/main -- \
  src/cnequity/query/__init__.py \
  src/cnequity/mcp_server/tools.py \
  src/cnequity/mcp_server/catalog.py
```

- 空输出 → 无冲突，直接 Step 2。
- 有输出 → 这 3 个文件在上游有改动，Step 4 需要合并。

### Step 2：把 `main` 重置到新版上游　📍 当前分支：切到 `main`

```bash
git checkout main
git reset --hard upstream/main        # 或 upstream/vX.Y.Z
```

> `main` 上的旧状态已完整保留在 `feature-query-yoy-qoq` 和你的 fork 上，`reset --hard` 不会丢东西。

### Step 3：把功能分支 rebase 到新 `main`　📍 当前分支：切到 `feature-query-yoy-qoq`

```bash
git checkout feature-query-yoy-qoq
git rebase main
```

### Step 4：解决冲突（仅当 Step 1 有输出）　📍 当前分支：`feature-query-yoy-qoq`（rebase 进行中）

只可能出现在 Step 1 列出的 3 个文件里。原则：**上游的新代码 + 你的「加法式」改动，两边都留**。

```bash
# 手工合并冲突标记后
git add . 
git commit -m "rebase main merge"
git rebase --continue
```

### Step 5：验证　📍 当前分支：`feature-query-yoy-qoq`

```bash
uv sync                                              # 新版可能改依赖/uv.lock
uv run pytest tests/unit/test_financial_metrics.py   # 你的测试
uv run cne --version                                 # 确认是新版本
```

### Step 6：强推功能分支回你的 fork　📍 当前分支：`feature-query-yoy-qoq`

```bash
git push --force-with-lease origin feature-query-yoy-qoq
```

> rebase 改写历史，普通 `git push` 会报 `non-fast-forward`，属正常；用 `--force-with-lease` 覆盖（更安全）。

---

## 4. 本次 0.27.0 升级实录（已完成的示例）

```bash
git remote add upstream https://github.com/rootSunc/CNEquity.git   # 一次性
git fetch upstream --tags
git checkout main && git reset --hard upstream/main                 # main → 0.27.0
git checkout feature-query-yoy-qoq && git rebase main                # 功能 rebase 到 0.27.0
uv sync                                                              # 在分支内创建.env环境并安装或更新依赖
uv run pytest tests/unit/test_financial_metrics.py
git push --force-with-lease origin feature-query-yoy-qoq            # 强推 fork
python -m pip install -e .                                          # 替换本地全局的cne版本
```

结果：功能提交 `7bb9eb86` 重放到 0.27.0 之上；`main` = `f365351f`（0.27.0）。

## 5. 常见坑与解决

| 现象 | 原因 | 处理 |
|---|---|---|
| `cne --version` 还是旧版本 | `uv sync` 装在 `.venv`，但裸 `cne` 命中系统 PATH 上的旧脚本 | 用 `uv run cne`，或先 `.venv\Scripts\Activate.ps1` |
| `git rebase --continue` 报 `no rebase in progress` | rebase 早已完成，没有遗留冲突 | 忽略，直接进入验证/推送 |
| `git push` 报 `non-fast-forward` | rebase 改写历史 | `git push --force-with-lease origin feature-query-yoy-qoq` |
| `uv` 未识别 | 未安装 uv | `pip install uv`；或改用 `python -m pip install -e .` 做 editable 安装 |

## 6. 环境备忘

- 工具链：`uv`（官方 CI 同款）。首次 `pip install uv`，之后 `uv sync` 建 `.venv` 并 editable 安装 `src/`。
- 运行入口：一律 `uv run <cmd>`（`uv run python` / `uv run pytest` / `uv run cne`），或先激活 `.venv`。
- 草稿清理（待办）：功能提交里混有 `mcp_query_cne/_tmp_*.txt`，后续可用 `git rebase -i` 拆出/删除，保持提交干净。
