# Agent Workbench

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

一个本地优先的多 Agent 工作台。它自己不提供模型，而是**驱动你机器上已经装好并登录的 CLI**
（opencode / Claude Code / Codex），提供 Antumi 那类工作台的核心能力：

- **多任务并行** —— 每个任务一个独立进程，互不阻塞
- **Git worktree 隔离** —— 每个任务切独立分支和工作树，多个 agent 同时改代码不会互相踩脚
- **实时日志流** —— 能看到 agent 在做什么，工具调用、思考、输出逐条流式呈现
- **结果审阅 diff** —— 任务结束后直接看改了什么，满意就一键合并回主分支
- **模型选择与用量可见** —— 每个任务可选不同模型，token 和花费实时统计
- **任务记录持久化** —— 关掉应用再打开，历史任务、日志、用量都还在

风格：专业科技（冷灰蓝、信息密度高、数字等宽）。

---

## 快速开始

```powershell
npm install
npm start          # 构建并启动桌面应用
```

开发模式（前端热更新）：

```powershell
npm run build:main
npm run dev        # 同时跑 vite 和 tsc watch，另开一个终端跑 npx electron .
```

### 只预览界面（不启动 Electron）

有些环境跑不了 Electron 窗口（远程 / 无头 / 沙箱）。这时有两种方式：

**静态预览**（mock 数据，看样式）：

```powershell
npm run preview
# 打开 dist/preview/preview.html
```

**实机运行**（真实主进程 + 真实 CLI，浏览器里操作）：

```powershell
node host.js
# 打开 http://127.0.0.1:5280/live.html
```

`host.js` 跑的是**同一套 TaskScheduler / TaskStore / 适配器**，只把 Electron 的 IPC
换成了 HTTP。所以调度、持久化、状态流转都是真的，界面也是同一份代码。

---

## 使用流程

1. 左侧点 `+` 添加一个**本地 git 仓库目录**
2. 点「新建任务」，选 agent、模型，写任务描述
3. 任务开跑，右侧「实时输出」能看到 agent 每一步
4. 完成后切到「改动审阅」，看 diff、决定是否「合并回基准分支」

> 没有用 git 的项目也能跑，但不会有 worktree 隔离（多任务会互相干扰），界面上会提示。

---

## 架构

```
src/
├── main/                   Electron 主进程
│   ├── adapters/           各 CLI 适配器（核心抽象）
│   │   ├── types.ts        AgentAdapter 接口
│   │   ├── stream.ts       子进程 → AgentEvent 的通用流式执行器
│   │   ├── opencode.ts     opencode 适配器
│   │   ├── claude.ts       Claude Code 适配器
│   │   ├── codex.ts        Codex 适配器
│   │   └── spawn.ts        Windows 上 .cmd/.ps1 的可执行文件解析
│   ├── core/
│   │   ├── scheduler.ts    任务调度：并行、事件缓冲、生命周期
│   │   ├── git.ts          worktree 创建/统计/合并
│   │   └── config.ts       项目列表等配置持久化
│   └── index.ts            IPC 注册与窗口
├── preload/index.ts        contextBridge 白名单 API
├── renderer/               React 界面
└── shared/types.ts         跨进程类型契约（单一来源）
```

### 加一个新的 CLI（比如 Aider、Cursor）

只需实现 `AgentAdapter` 接口，然后注册到 `src/main/adapters/index.ts`：

```ts
export class AiderAdapter implements AgentAdapter {
  kind = 'aider' as const;
  async detect() { /* 返回 { available, path, version } */ }
  async listModels() { /* 返回 ModelOption[] */ }
  run(ctx, signal) {
    // 把 CLI 的 JSON 行流归一化成 AgentEvent
    return streamProcess({ ...ctx, normalize: (raw, taskId) => ({...}) });
  }
}
```

UI 和调度器完全不用改 —— 它们只认 `AgentEvent`，不认具体是哪个 CLI。

### 三个 CLI 的接口差异（已实测）

| CLI | 版本 | 非交互调用 | 流式输出 |
|---|---|---|---|
| opencode | 1.19.6 | `opencode run --format json <prompt>` | JSONL |
| Claude Code | 2.1.334 | `claude -p --output-format stream-json --verbose <prompt>` | JSONL（`--verbose` 必需） |
| Codex | 0.173.0 | `codex exec --json --skip-git-repo-check <prompt>` | JSONL |

注意点：
- **claude** 不加 `--verbose` 会直接报错
- **codex** 会从 stdin 读额外输入，必须显式关掉 stdin，否则挂住
- Windows 上 npm 装的 CLI 是 `.cmd` / `.ps1`，Node 不能直接 spawn，`spawn.ts` 负责找到真正的可执行文件

---

## 测试

```powershell
node e2e-test.js       # 单任务全链路：worktree → agent → diff → 清理
node e2e-parallel.js   # 三任务并行：验证隔离（不同 agent）
node e2e-merge.js      # 合并闭环：审阅 → 合并 → 验证文件真的进了主仓库
node e2e-persist.js    # 持久化：重启恢复、中断标记、日志回读、坏文件容错
```

前三个需要一个测试仓库 `.wb-test-repo`（在上一层目录），可以先建：

```powershell
cd ..
mkdir .wb-test-repo; cd .wb-test-repo
git init; git config user.email t@e.com; git config user.name T
echo "def greet(name):" > app.py
git add -A; git commit -m initial
```

---

## 已知限制

- **Electron 窗口在部分环境起不来**。如果 `electron --version` 都无输出，通常是缺图形会话或被策略拦截；改用上面的「只预览界面」。
- `ELECTRON_RUN_AS_NODE` 环境变量如果被设成 `1`，Electron 会退化成纯 Node 模式，`app` 为 undefined。`npm start` 已经处理了，手动启动时记得清掉：`Remove-Item Env:ELECTRON_RUN_AS_NODE`
- 合并时如果主仓库有未提交改动会被拒绝（避免弄丢你的工作），需要先提交或 stash
- 关掉应用时仍在运行的任务，重启后会标记为「已中断」，worktree 和改动会保留，需要你手动审阅或清理
- 日志持久化只保留每个任务最后 2000 条事件（更早的会被裁掉，避免磁盘无限增长）

---

## 数据存在哪

任务记录存在 Electron 的 userData 目录：

```
%APPDATA%\agent-workbench\tasks\
├── index.json        所有任务元数据
└── <taskId>.jsonl    每个任务的事件流（一行一条）
```

- 元数据用「写临时文件再 rename」原子替换，写到一半崩溃不会留下坏 JSON
- 事件用 JSONL 追加写，天然抗崩溃（最多丢最后半行），读取时从尾部取最后 N 条
- `index.json` 损坏时会降级成空列表而不是启动失败
- 孤儿事件文件（index 里已没有对应任务）在启动时自动清理

---

## 许可证

[MIT](./LICENSE) © 2026 wuyu

