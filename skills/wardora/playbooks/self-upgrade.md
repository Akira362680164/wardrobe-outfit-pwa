# 从 GitHub Release 自检与原位对齐版本

> 适用场景：检查最新版本、从 `Akira362680164/wardrobe-outfit-pwa` 的 GitHub Release 拉取产物并原位更新 Muse Space、纯对话 Skill 或 Dot Site。确保不同人、不同 Agent 始终对齐同一版本。

## 固定执行顺序（后端优先）

1. **读取最新正式版清单**：
   - 查询 `https://api.github.com/repos/Akira362680164/wardrobe-outfit-pwa/releases/latest`（或用户指定的 tag，如 `v2.2.0`）。
   - 获取并保存 `release-manifest.json` 与 `SHA256SUMS.txt`。
2. **核对权威云端版本（硬门禁）**：
   - 调用 `getConnectionStatus()`（或读取 `https://api.zhengfangapps.cloud/api/version`）取得云端 `releaseVersion`、`gitCommit`、`toolCount`、`fullToolCount`、`minClientVersion`、`skillVersion`。
   - **后端未先升到位时禁止提前切前端/Skill**：若云端 `releaseVersion` 低于 `release-manifest.json` 的 `minBackendVersion`，立即停下并告知用户先在云端执行 `sudo python3 /opt/wardrobe-cloud/deploy-from-release.py <releaseVersion>`。
3. **按宿主角色选择对应资产并校验 SHA256**：
   - 含前端页面的 **Muse Space**：下载 `wardora-muse-bundle-<ver>.zip`
   - 仅升级 Skill（含已有 Space 但只更新规则）或 **Muse 独立账号（无 Space）**：下载 `wardora-skill-<ver>.zip`
   - **Dot Site（含 Worker + 前端）**：下载 `wardora-dot-bundle-<ver>.zip`
   - 解压前必须校验下载文件 SHA256 与 `SHA256SUMS.txt`、`release-manifest.json` 完全一致；不一致立即中止。
   - 若宿主环境无法直连 GitHub，请用户从同一 Release 页面下载对应资产上传，继续执行相同的 SHA256 校验与原位更新。
4. **原位覆盖公共层，严守私有态隔离**：
   - **Muse Space / 独立账号**：保留既有 Space ID、个人独立 Token 与投影缓存；先保全 `outbox` 中所有 `pending` / `conflict` / `failed` 状态，禁止丢弃或重复提交。仅升级 Skill 不动 Space 前端、宿主和已有缓存；若同时要求修复图片同步，按录入 Playbook 的双变体预同步门禁补齐缺失缓存，不改权威业务数据；明确全量升级才用 `frontend-dist/` 原位替换前端静态资源。停用旧 `muse-wardrobe-intake`，用 `skills/wardora/` 原位替换 Skill；刷新连接器 `tools/list` 并核对工具数等于 `manifest.toolCount`（按当前授权 scope）。
   - **Dot Site**：保留既有私有 Site ID、真实 `.openai/hosting.json`、域名、插件绑定与全部 Secrets（包内 `.openai/hosting.example.json`、`dist/.openai/hosting.json` 与 `.env.example` 均为脱敏占位符，**严禁覆盖真实 `.openai/hosting.json`**）。覆盖 `dist/client/`、`dist/server/` 及 Worker 源码，运行 `node --test tests/worker.test.mjs`，原位热更新 Site 并刷新插件工具目录。
   - **通用红线**：不新建 Space/Site、不换 Token、不跨用户复用凭据、不重置业务数据、不新建或启用任何定时任务。
5. **升级后只读验收与汇报**：
   - 调用 `getConnectionStatus()`、`getToday()`、`listGarments({ limit: 1 })`、`listWeatherOverrides({ startDate, endDate })`（无覆盖数据时返回空列表正常）。
   - 页面端核对桌面与 `390×844` 手机亮暗主题无横向溢出、控制台 0 报错、三张天气卡无 `1970-01-01` 时间。
   - 向用户汇报：`releaseVersion`、`gitCommit`、当前授权下实际 `toolCount`、Space/Site ID 未变、Muse `outbox` 已保全，以及设置页实际版本；兼容的 Skill 单独升级允许前端/后端低于 Skill 版本，不冒称全栈升级。
