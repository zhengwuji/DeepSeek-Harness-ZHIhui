# 仓库开发与版本号递增规则

## 1. 递增式版本号铁律（`v1` 起步，每次 `+1`）

- 当前基准版本号为 **`v1`**，以根目录 [`VERSION`](VERSION) 文件为唯一基准。
- **以后每次执行修改、添加、删除、修复等改动**（包括代码、插件、脚本、配置、规则、文档等），在完成本轮任务交付前，**版本号必须严格 `+1` 递增**：
  - `v1` → `v2` → `v3` → `v4` → …（纯整数递增）
  - 同一轮任务 / 同一次逻辑提交内的多处关联改动合并递增 **1 次**。
  - 禁止跳过编号、禁止回退版本号、禁止自行改成 `1.0.1` / `1.1.0` 等小版本号（除非用户明确要求变更规则）。

## 2. 兼容映射说明（`vN` ⇄ `N.0.0`）

为兼容 npm/pnpm、`dsh-plugin/package.json` 与 Antigravity `antigravity-plugin/plugin.json` 的语义化版本（SemVer）校验要求：

- 项目对外版本号与 [`VERSION`](VERSION) 统一使用 **`vN`**（如 `v1`、`v2`、`v3`）。
- 清单文件与运行时常量按 **`vN` ⇄ `N.0.0`** 一一对应（如 `v1` → `1.0.0`，`v2` → `2.0.0`）。
- DSH 面板前端 `dsh-plugin/lib/client.js` 通过 `formatVersionLabel()` 将 `N.0.0` 自动渲染为 **`vN`**。

## 3. 每次递增必须同步更新的文件清单

假设当前版本号为 `vN`，递增后为 `vM`（`M = N + 1`），必须同步更新以下全部位置：

| 文件 | 更新内容 |
| :--- | :--- |
| `VERSION` | 改为 `vM` |
| `dsh-plugin/package.json` | `"version"` 改为 `"M.0.0"`；`description` 中的 `vN` 改为 `vM` |
| `antigravity-plugin/plugin.json` | `"version"` 改为 `"M.0.0"` |
| `dsh-plugin/lib/store.js` | `export const PLUGIN_VERSION = 'M.0.0';` |
| `antigravity-plugin/server/mcp-server.mjs` | 顶部注释 `(vM)`；`const SERVER_VERSION = 'M.0.0';` |
| `dsh-plugin/lib/client.js` | 顶部注释与加载文案中的 `vM`（运行徽章自动读取并显示为 `vM`） |
| `README.md` | 标题与核心功能清单标题中的 `vM` |
| `AI使用教程.md` | 标题中的 `vM` |
| `dsh-plugin/README.md` | 标题中的 `vM` |
| `antigravity-plugin/rules/AGENTS.md` | 标题中的 `vM` |
| `antigravity-plugin/skills/dsh-commander/SKILL.md` | 标题中的 `vM` |

> **禁止误改内部常量**：`dsh-plugin/lib/store.js` 中的 `PROMPT_TEMPLATE_VERSION`（提示词模板迁移版本）与 `antigravity-plugin/server/mcp-server.mjs` 中的 `DEFAULT_PROTOCOL_VERSION`（MCP 协议版本）不属于项目版本号，严禁跟随递增。

## 4. 改后自检（强制）

每次递增版本号后，优先运行一键递增脚本并执行全套测试：

```powershell
node scripts/bump-version.mjs
node scripts/bump-version.mjs --check
node --test tests/*.test.mjs
```

`tests/e2e-bridge-mcp.test.mjs` 会自动校验 `VERSION` 与 `package.json`、`plugin.json`、`mcp-server`、`dsh_status`、`panel state` 的版本号是否严格一致（`vN` ⇄ `N.0.0`），任何一处漏改都会直接测试失败。

## 5. 汇报要求

每次完成改动交付时，在回复中注明本次版本号变化（例如：`v1 → v2`）。
