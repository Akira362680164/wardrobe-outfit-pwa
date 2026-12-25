# Dot 私有 Site 页面接入

前端 `npm run build:dot` 产出 `dist/dot`。静态页发同源 `POST /api/actions` 和 `GET /wardrobe-assets/{resource}/{entityId}/{assetId}/{variant}`，**不读取也不保存 Wardora grant**。业务数据和图片均在现有 Wardora 服务，页面不需要另一套 D1/R2。

## 正确接线

可执行适配器是服务端文件 [host/wardrobe-host.mjs](host/wardrobe-host.mjs)，用法和示例见 [host/README.md](host/README.md)。不要把 host 模块放进静态目录，也不要自行实现一条透传任意 URL 的代理。

1. 站点和静态资源设为 private。先通过受信任的平台途径核验站内 Owner 和安装 ID，固定到 expectedPrincipal。仅从**平台验证过的服务端身份**实现 authenticate；不能仅信浏览器自报的普通 header。若使用平台认证身份头，部署前必须验证平台会移除外部同名头，并确保没有可绕开平台的其他 ingress；这点本轮未在真实 Site 验证。没有可靠来源时拒绝访问，不做不受限的首次自动认主。
2. 为每个私有安装配置固定的 HTTPS API origin 与该 Owner 独立的 Wardora grant，通过宿主 Secrets 提供 getGrant。不同用户不共用令牌；严禁把令牌写入 Vite 配置、静态包、日志、URL、聊天或网页存储。
3. 以 mode=dot、mountPath=/ 初始化桥；用它响应上述两个入口。身份/归属检验必须覆盖图片和静态内容，不仅是 POST。服务端将页面操作转到 `POST /api/agent/ui/actions`、图片转到同前缀下实体级 assets 入口；**不要**转到旧的 `/api/agent/actions` 或 MCP。API 必须先部署新路由和 0029 迁移。
4. 保持 `{ action, args, actionCallId }` / `{ data }`、`{ error: { code, message, current? } }`。桥区分版本冲突和同一幂等 ID 的请求内容不符，不将后者误报为需刷新版本。Dot 禁止通过页面 `saveConnectionToken` 写秘密。

## 真站验收清单（未部署，不代表已完成）

- 未配置 grant 时正常展示未连接；其他账号、未认证、意外配置的公开入口不得读业务数据或图片。
- 合成账号登录，在手机/桌面查看四页；改一件衣服、查询另一页、读回同一条记录。检查图片响应是二进制而非含令牌外链。
- 对话新建衣物后，已打开且可见的窗口在下一轮同步刷新；撤销 grant 后读写和图片拒绝。区分浏览器可见版本轮询与后台推送。
- 当前源码不是新的 ChatGPT MCP Plugin，只是页面适配器。若另需把相关业务操作作为 Dot 原生工具，独立评审/封装，不要向页面暴露 MCP 令牌；是否可从页面回发当前聊天未在此验证。
