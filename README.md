# litebuddy

个人使用的轻量桌面超级智能体（macOS）：菜单栏常驻的悬浮面板，可对话、截图/拖拽文件、操作本机 App 与浏览器、读写文件系统。

- 多 Agent 接入：直接驱动本机已登录的 CodeBuddy / Claude Code / Codex / Gemini CLI（不使用各家 SDK）
- 权限模型：常规操作自动放行，硬规则静默拒绝，高风险操作弹确认卡片
- 右上角提醒：任务完成 / 需要确认 / 出错；外观支持跟随系统、浅色、深色
- 数据目录：`~/.litebuddy`（uploads / outputs / workspace / sessions.db / audit.jsonl）

## 目录

- `prototype/index.html` — 可交互的界面原型（视觉与交互基线）
- `daemon/` — Bun + TypeScript 守护进程（Provider、策略、会话、MCP 工具）
- `helper/` — Swift 辅助进程（辅助功能树、输入事件、截屏）
- `app/` — Tauri 2 应用壳（前端 + Rust 宿主）
- `docs/plans/` — 技术设计与实现计划

## 文档

- 设计：`docs/plans/2026-12-23-litebuddy-design.md`
- 计划：`docs/plans/2026-12-23-litebuddy-plan.md`
