# Wardora 私有宿主桥（Muse / Dot / 自有站点）

这里是独立的 **服务端** Fetch API 适配器，不含任何 Muse 或 ChatGPT Sites 专有 SDK，也不是浏览器代码。业务数据和图片仍由 Wardora API 持有。

## 接入契约

- Muse：把 `npm run build:muse` 产生的 `dist/muse` 放在宿主的私有目录（例如 `/space/closet/`；页面 URL 必须保留目录结尾斜杠或以该目录下的 `index.html` 打开），该目录下的 `POST actions` 和 `GET wardrobe-assets/...` 交给桥。
- Dot：静态产物 `dist/dot`，根目录 `POST /api/actions`、`GET /wardrobe-assets/...` 交给桥。
- 自有 HTTPS 后端仅可配置为固定 origin（例如 `https://api.example`），不能由页面参数或请求头决定。
- 所有请求只经过桥，由桥读取已绑定当前私有安装的服务端 Token 并注入 Bearer Header。API 的业务授权、读写 scope、图片归属、行版本、幂等校验不因过桥而被绕过。
- 新 API 使用 `/api/agent/ui/actions` 与 `/api/agent/ui/assets/{resource}/{entityId}/{assetId}/{variant}`；原有原生 Agent/MCP 接口不变。

## 示例：已由平台验证身份的私人安装

这是宿主适配接口示例；`verifiedSessionPrincipal`、`secretVault`、`privateAssets` 是需要宿主提供的现有能力，**不是可直接调用的 Muse SDK**。

```js
import { createWardrobeHost } from './wardrobe-host.mjs';

const host = createWardrobeHost({
  mode: 'muse', // Dot 私有 Site 使用 'dot'
  origin: HOST_CANONICAL_HTTPS_ORIGIN,
  mountPath: '/space/closet/', // Dot 使用 '/'
  apiBase: WARDROBE_API_ORIGIN,
  expectedPrincipal: {
    userId: OWNER_HOST_ACCOUNT_ID,
    installationId: PRIVATE_INSTALLATION_ID,
  },
  // 必须由当前可信、已验证的服务器会话/平台入口返回身份。
  // 不允许读取客户端自行设置的普通 HTTP 头或 JSON 作为认证证据。
  authenticate: async request => verifiedSessionPrincipal(request),
  // 按经过核验的安装/Owner 查独立服务端秘密。无授权返回 null。
  getGrant: async principal => secretVault.readWardrobeGrant(principal),
});

async function privateHandler(request) {
  const routed = await host(request);
  if (routed) return routed;
  // 静态产物也必须维持安装原有的私有访问边界。
  return privateAssets.serveAuthenticated(request);
}
```

不要把 `host/*.mjs` 与 `frontend/dist` 一并发布到静态资源。生产构建不能把 Token 放进 JS、query string、日志、浏览器存储或构建环境的 VITE 变量。宿主接入时必须先通过真实授权确认 OWNER_HOST_ACCOUNT_ID、PRIVATE_INSTALLATION_ID，并服务端人工配置对应本人 Wardora Grant；如果宿主使用代理的认证头，须确认其只能由平台可信入口注入且会剥离客户端同名 header。不要采取首次不受约束的自动认主。

## Muse 的连接 Token 动作

前端既有 `saveConnectionToken` 调用保持不改。默认桥 **拒绝此动作**，且不回放任何 Token；推荐私有安装由管理员在服务端密钥入口录入。仅校验 Token 可用性，不能证明它属于当前 Muse 登录用户。需要页面录入时，宿主必须同时提供以下两个可选接口，并先实现可靠的账户绑定：

- `verifyAccountBinding(principal, token) => boolean`，必须以独立可信身份建立 Wardora 账户与宿主当前 Owner 的绑定，且验证该确切 token 指向同一 Wardora 账户；不能硬编码 true 或仅看 `getConnectionStatus.connected`。
- `saveGrant(principal, { token, expectedToken, clientMutationId }) => 'stored' | 'conflict'`，必须按 Owner/Installation 独立存储，原子 CAS，拒绝 stale expectedToken；同 ID 同内容重试应安全返回，冲突请求不得覆盖。只有成功提交后才返回 stored。

桥只有验证账号绑定并执行真实 API `getConnectionStatus`、确认有效 read scope 后才调用 `saveGrant`，再从秘密存储读回一致才确认成功。只以 Authorization 送候选 Token，不提交 `saveConnectionToken` 到 Wardora API。验证失败、缺宿主能力、Dot 模式一律拒绝。这个仓库未假定 Muse 是否支持这些可信宿主能力；已验证平台接口前不要启用页面录入。

## 隔离与验收

- POST 必须有严格相同 Origin，附有 Sec-Fetch-Site 时必须为 same-origin；普通 JSON 请求体受限 128 KiB，`appendGarmentImage` / `createOutfit` / `updateOutfit` / `createWishlistItem` / `updateWishlistItem` 五项图片写动作受限 12 MiB（`UPLOAD_REQUEST_LIMIT`）；仅接受显式登记的 42 个 UI action 名称（16 读：`getConnectionStatus` / `getSyncVersion` / `getToday` / `listGarments` / `getGarment` / `listLocations` / `listOutfits` / `getOutfit` / `listPlans` / `listPackingLists` / `getPackingList` / `listWishlist` / `getWishlistItem` / `searchWeatherLocations` / `listWeatherOverrides` / `getWardrobeProfile`；26 写：15 项常规写 + 3 项图片写 + `upsertPackingList` / `deletePackingList` / `updateImageProvenance` / `setDailyRecommendations` / `setWeatherLocation` / `updateWardrobeProfile` / `recordGarmentObservation` / `updateGarmentObservation`）。
- 调用 ID `actionCallId` 校验与后端一致：`/^[A-Za-z0-9._:-]{1,160}$/`。
- 图片只允许当前宿主认证通过、固定实体类型和 UUID 的 GET，向后端保留 resource/entityId/assetId/variant；不发含密钥的 URL，也不提供公开图床。禁止跨站 Fetch、SVG/HTML 等不支持 MIME，禁止上游跳转，浏览器响应为 private/no-store、nosniff、same-origin CORP。
- API 与图片请求不转发浏览器 Cookie、Authorization 或任意 URL/请求头。上游错误不反射堆栈、令牌或任意错误字符串；状态映射 401/403、404、409（明确区分 `revision_conflict`、`mutation_conflict`、`mutation_in_progress`、`precondition_failed`）、400/422、429（透传整数秒 `Retry-After`）、5xx；网络故障 502。
- 宿主须确认 HTTPS 页面、同源相对 URL、实际平台身份验证与账号绑定、浏览器网络层不泄漏 Authorization、遗失/撤销 Grant 的处理。测试成功前不得部署正式空间。

本目录运行 `node --test host/wardrobe-host.test.mjs`（在 apps/agent-wardrobe 下），覆盖固定 HTTPS 目标、用户/安装隔离、伪造身份、CSRF、动作名单、版本冲突、图片类型/跨站限制、凭据受控保存和断连接。该组为 Fetch 层单元测试，不能代替实际数据库/平台验收；本机实际数据库集成另执行。
