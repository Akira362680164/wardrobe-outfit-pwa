# Wardora 统一发布与多端对齐指南（GitHub Single Source of Truth）

`Akira362680164/wardrobe-outfit-pwa` 的 **GitHub Release** 是 Wardora 全栈（后端、Muse Space、Dot Site、Skill 与 MCP Schemas）的唯一官方发布平台。

## 1. 标准 Release 资产（每次发版自动生成并附 SHA256 校验）

| 资产 | 用途 |
| --- | --- |
| `release-manifest.json` | 唯一版本清单：`releaseVersion`、`gitCommit`、`toolCount`、`minBackendVersion`、`minClientVersion`、`skillVersion`、资产 SHA256 |
| `SHA256SUMS.txt` | 全量资产 SHA256 校验和 |
| `wardora-backend-runtime-vX.Y.Z.tar.gz` | 云端 `wardrobe-cloud` 运行时构建包 |
| `wardora-muse-bundle-vX.Y.Z.zip` | Muse Space 原位升级包（`frontend-dist/` + `skills/wardora/` + `schemas/` + `host-reference/`） |
| `wardora-dot-bundle-vX.Y.Z.zip` | Dot Site 原位热更新包（脱敏 Worker + `dist/client/` + `dist/server/` + `hosting.example.json`） |
| `wardora-skill-vX.Y.Z.zip` | 仅升级 Skill（包括有 Space 的账号）/ 纯对话 Agent 专用 Skill 包（`skills/wardora/`） |
| `wardora-schemas-vX.Y.Z.json` | 完整 MCP 工具 Schema JSON |

所有公共包均经过 CI 脱敏门禁，不包含任何私钥、JWT、Token、真实 `project_id`、私有域名、`.env`、真实 `hosting.json` 或 APK。

## 2. 发版流程（开发者侧）

1. 同步更新唯一版本真源：
   - `release-version.json`
   - `services/wardrobe-api/src/release-info.ts`
   - `skills/wardora/SKILL.md` frontmatter `version`
2. 校验与提交：运行 `npm run release:check && npm run schemas:check && npm run skills:refs:check`，提交并推送至 `main`。
3. 打不可变 SemVer Tag 并推送：
   ```bash
   git tag -a vX.Y.Z -m "Wardora vX.Y.Z"
   git push origin vX.Y.Z
   ```
4. GitHub Actions（`.github/workflows/release.yml`）自动完成全量测试、脱敏打包、SHA256 校验并发布 GitHub Release。已发布 Tag 永不覆盖，热修一律递增补丁号。

## 3. 按清单检查兼容性后升级

**v2.5.0 共享拼贴前端**　已运行 v2.4.2 或更高兼容后端时，可以只更新客户端，无需部署后端或迁移数据库。先核对 `release-manifest.json` 的 `minBackendVersion` 与当前只读版本，按文件名逐项校验下载。前后端显示的版本号可以不同。

- Muse 在各自既有 Space 更新 `frontend-dist/`、`skills/wardora/` 与既有工具目录。保留宿主图片代理、缓存、未提交队列和账号绑定。发布包的 `host-reference/` 仅供比对。
- Dot 先解压到独立目录，在解压根运行 `node --test tests/worker.test.mjs`。只替换原站点的 `dist/client/`、`dist/server/` 及对应的 `worker/index.js` 模板，部署入口为已注入工具目录的 `dist/server/index.js`。不要整包覆盖本地配置。两个客户端都须带齐 `assets/` 中的拼贴计算脚本，保留可回退的上一版静态资源。
- 更新后检查今日主推和备选、换件、图片、深浅主题和版本。若有异常，恢复上一份已验证的客户端和 Worker。下方云端升级流程仅适用于另行批准且确需更新后端的发布。


1. **云端后端一键升级**：
   ```bash
   sudo python3 /opt/wardrobe-cloud/deploy-from-release.py vX.Y.Z
   ```
   若云主机直连 GitHub Release CDN 超时，改走本机中转模式（同样执行完整 `SHA256SUMS.txt`、`release-manifest.json` 与 `composeSha256` 校验）：
   ```bash
   RELAY=/tmp/wardora-relay-vX.Y.Z && mkdir -p "$RELAY" && gh release download vX.Y.Z --repo Akira362680164/wardrobe-outfit-pwa -p release-manifest.json -p SHA256SUMS.txt -p wardora-backend-runtime-vX.Y.Z.tar.gz -D "$RELAY" && curl -sSL "https://github.com/Akira362680164/wardrobe-outfit-pwa/archive/refs/tags/vX.Y.Z.tar.gz" -o "$RELAY/source-vX.Y.Z.tar.gz"
   scp -r "$RELAY" wardrobe-cloud:/tmp/
   ssh wardrobe-cloud "sudo python3 /opt/wardrobe-cloud/deploy-from-release.py vX.Y.Z --from-dir /tmp/wardora-relay-vX.Y.Z && sudo rm -rf /tmp/wardora-relay-vX.Y.Z"
   ```
   脚本会自动：校验 `SHA256SUMS.txt` 与 `release-manifest.json` → `pg_dump` 备份与隔离恢复实测 → 构建镜像并执行 3 次受控真实和风 Weather v1 探测 → 无停机滚动替换 `wardrobe-api` 与 `recommendation-worker` → 验证公网与双真实 owner 只读及 11 项完整性（任一步失败自动回滚）。
2. **Muse（本人及女朋友账号）/ Dot 一句话对齐**：
   - 发给你的 Muse 和女朋友的 Muse（均有 Space 页面，各自保留自己的 Space ID、`outbox` 与独立 Token）：`前往 Akira362680164/wardrobe-outfit-pwa Release vX.Y.Z，下载 release-manifest.json、SHA256SUMS.txt 与 wardora-muse-bundle-vX.Y.Z.zip 校验 SHA256，原位升级 Space、skills/wardora/ 与工具目录（按清单确认完整工具数，v2.5.0 为 46），保全 outbox 和当前账号个人 Token，汇报前后端版本、工具数与只读验收结果。`（若本次仅更新 Skill，即使已有 Space 也改下 `wardora-skill-vX.Y.Z.zip`，校验后仅替换 Skill；符合 manifest 最低后端版本即可，无需重新发布页面或更换授权。）
   - 发给 Dot：`去 Akira362680164/wardrobe-outfit-pwa 最新 Release（vX.Y.Z），下载 wardora-dot-bundle-vX.Y.Z.zip 校验 SHA256，保留原私有 Site ID、真实 .openai/hosting.json 和 Secrets 原位热更新，跑通 tests/worker.test.mjs，验收桌面及 390×844 深浅色并汇报版本与工具数。`

> 若某个宿主环境无法直连 GitHub，直接从同一 Release 页面下载对应的 zip 上传，按同样校验与验收流程执行。
