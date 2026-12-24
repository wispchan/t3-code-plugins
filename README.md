# t3-code-plugins

配合 `t3-code-plugin` 宿主的个人 T3 Code 插件集合与零运行时类型 SDK（兼容官方 `plugin.json` `apiVersion: 1` 核心子集）。

## 目录结构

- `sdk/`：零运行时 TypeScript 声明（`index.d.ts`）与轻量辅助函数（`index.mjs`）
- `plugins/sidechat-status/`（`local.sidechat-status`）：纯前端插件，当侧聊（Side chat）运行时将父会话顶入侧边栏「工作中」分组，显示「侧聊中」/ `Side chat` 标签与运行/未读角标，并在父会话已收尾时自动捞回活跃区
- `plugins/antigravity-swarm/`（`local.antigravity-swarm`）：前后端双端插件，按需通过虚拟 `sidecar_sdk` 启动 Antigravity 内置 `swarm_board`，在右侧面板渲染 Swarm Tab 并支持 `sidecar://swarm_board/...` 链接跳转、主题同步、401 票据无感续期、成员子会话跳转和文件预览
- `scripts/link-plugins.mjs`：一键软链/卸载/查看 `~/.t3/userdata/plugins/` 状态

## 使用

```bash
# 运行全部单元测试
npm test

# 软链到默认 ~/.t3/userdata/plugins/
npm run link

# 查看软链状态
npm run status

# 也可直接在 T3 Code 的「设置 → 插件」页面粘贴本地插件路径以软链方式添加并热重载
```
