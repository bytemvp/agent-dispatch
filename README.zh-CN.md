# agent-dispatch

[English](./README.md) | 简体中文

**让当前宿主 Agent 负责出方案与 Code Review，把编码实施委派给任意本地 Coding CLI。**

零依赖跨宿主 Agent Skill，适用于 **Claude Code、Codex、Antigravity、Cursor、OpenCode、pi、omp、Copilot CLI、Qwen Code、Herdr** 等工具——支持单任务或并行 Git worktree 委派、有限轮次自动返工、本地 Web 监控台以及通用 **MCP App** 实时监控。

## 工作流

```text
用户需求 ─▶ [1] 宿主 Agent 调研代码 & 输出实施方案
         ─▶ [2] 选择本地 Worker CLI（单任务 / 多子任务并行分配）
         ─▶ [3] 无头派发执行（自动实时监控 + 可选 Git worktree 隔离）
         ─▶ [4] 宿主 Agent 独立审查 Diff 并跑测试
                └─ 有问题？自动带 Review 意见 --resume-run 返工（默认最多 2 轮）
```

## 快速开始

前置依赖：**Node.js >= 20** 及至少一个本地 Coding CLI。

```bash
npx @bytemvp/agent-dispatch
```

一条命令自动安装 Skill 到 `~/.agents/skills/agent-dispatch`，同步到本机已探测到的宿主目录，并自动配置原生插件（Antigravity / Herdr）；重复运行即原地热更新。

### 常用命令

```bash
npx @bytemvp/agent-dispatch doctor            # 体检：查看已装宿主、插件、MCP 与可用 Worker CLI
npx @bytemvp/agent-dispatch install --mcp     # 额外为桌面端注册通用 MCP App 监控服务
npx @bytemvp/agent-dispatch install --rule    # 额外启用常驻工作流触发规则
npx @bytemvp/agent-dispatch ui                # 打开本地 Web 监控台（127.0.0.1:47821）
npx @bytemvp/agent-dispatch uninstall         # 清理卸载（可搭配 --mcp / --rule）
```

> 仅需通过 Agent Skills CLI 安装纯 Skill？运行 `npx skills add bytemvp/agent-dispatch`。

## 核心特性

- **单任务 / 多 Agent 并行委派**：小任务单兵直出；大任务按模块拆分，支持混搭不同 Agent 或同一 Agent 多开，各自运行在隔离 Git worktree 中，带跨任务冲突预检与多波次自动衔接。
- **独立验证与局部返工闭环**：宿主不轻信 Worker 自述，独立看 Diff、跑测试；失败时仅对未通过的子任务 `--resume-run` 精准返工。
- **全过程可视监控**：完整思考流、合并工具卡片、实时 Diff 预览与一键中止——覆盖 Antigravity 内嵌/侧边栏、SEP-1865 MCP Apps（Claude Desktop / Cursor / VS Code）、Streamable HTTP `/mcp`、Herdr 分栏与零依赖本地 Web 监控台。
- **8 个内置 Worker + 自定义档位**：开箱支持 `pi`、`omp`、`codex`、`claude`、`opencode`、`agy`、`copilot`、`qwen`，并可扩展模型预设与任意自定义 CLI。

## 自定义配置（可选）

在 `~/.agents/agent-dispatch.json` 或 `<workspace>/.agents/agent-dispatch.json` 中配置模型预设（`profiles`）或自定义 CLI（`customAgents`）：

```json
{
  "defaults": { "maxAutoFixRounds": 2, "maxConcurrency": 3 },
  "profiles": {
    "codex-high": { "adapter": "codex", "label": "codex (high)", "extraArgs": ["-c", "model_reasoning_effort=\"high\""] },
    "pi-sonnet": { "adapter": "pi", "label": "pi (sonnet:high)", "model": "sonnet", "thinking": "high" }
  }
}
```

## 详细文档

| 文档 | 内容说明 |
| :--- | :--- |
| [安装与 CLI 指南](./docs/install.md) | 全部安装选项、12 宿主目录矩阵、`--mcp`、`--rule`、`doctor` 与生态插件 `export` |
| [实时监控与 MCP App](./docs/monitor.md) | 各宿主监控形态、Streamable HTTP `/mcp`、`events.jsonl` 与控制命令 |
| [Worker 适配器说明](./skills/agent-dispatch/references/adapters.md) | 内置 CLI 参数、权限策略、断点续传与 Windows 兼容细节 |
| [配置与 Batch 清单规范](./skills/agent-dispatch/references/config-schema.md) | 完整 `defaults`、`profiles`、`customAgents` 与 `run-batch` 清单字段 |

## 本地开发与测试

```bash
npm test
npm run doctor
```

## 开源协议

MIT — 详见 [LICENSE](./LICENSE)。
