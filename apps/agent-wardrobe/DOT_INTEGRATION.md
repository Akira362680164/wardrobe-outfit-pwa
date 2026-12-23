# Dot Site 集成说明（Agent 衣橱前端）

前端构建产物：`dist/dot`（由 `npm run build:dot` 生成）。前端所有请求均发往同源 `POST /api/actions`，浏览器永不接触 `WARDROBE_GRANT_TOKEN`。

## 一、Worker 必备要求

1. **静态资源**：托管 `dist/dot` 为 `ASSETS`，无需 D1 / R2（业务数据与图片均保存在自有衣橱服务器）。
2. **身份校验**：处理 `POST /api/actions` 前校验平台注入的 `oai-authenticated-user-id` 请求头，必须严格等于 Secret `EXPECTED_OAI_USER_ID`；缺失或不匹配直接返回 `403`。
3. **Secret 注入与转发**：从 Worker Secrets 读取 `WARDROBE_API_BASE` 与 `WARDROBE_GRANT_TOKEN`，仅在服务端追加 `Authorization: Bearer <WARDROBE_GRANT_TOKEN>` 转发到 `<WARDROBE_API_BASE>`。Token 不得写入前端产物、日志或响应体。
4. **Action 协议**：解析请求体 `{ action, args, actionCallId }`，返回 `{ data }` 或 `{ error: { code, message, current? } }`。HTTP 401/404/409/422/5xx 精确映射为 `not_connected`/`not_found`/`revision_conflict`（含 `current`）/`validation`/`server`。
5. **隐藏 Muse 专属动作**：Dot 模式下不调用 `saveConnectionToken`；如被误调直接返回 `403` / `validation`。
6. **双账号部署**：每位用户使用同一份源码与 Worker 模板在各自账号部署独立的私有 Site，分别在各自的 Site Secrets 中填入各自的 `WARDROBE_GRANT_TOKEN` 与 `EXPECTED_OAI_USER_ID`。

## 二、Worker 核心校验伪代码

```js
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/actions' && request.method === 'POST') {
      const callerId = request.headers.get('oai-authenticated-user-id');
      if (!env.EXPECTED_OAI_USER_ID || callerId !== env.EXPECTED_OAI_USER_ID) {
        return json({ error: { code: 'not_connected', message: '账号身份不匹配' } }, 403);
      }
      if (!env.WARDROBE_GRANT_TOKEN || !env.WARDROBE_API_BASE) {
        return json({ error: { code: 'not_connected', message: 'Site Secret 未配置' } }, 401);
      }
      const payload = await request.json();
      // 根据 payload.action 转发至 ${env.WARDROBE_API_BASE}/...
      // 仅在服务端注入 Authorization: Bearer ${env.WARDROBE_GRANT_TOKEN}
    }
    return env.ASSETS.fetch(request);
  },
};
```

## 三、给 Dot 的部署提示词

```text
请基于上传的「衣橱穿搭助手」前端（`dist/dot`）部署一个 **private（仅我本人可访问）** 的 ChatGPT Site，无需 D1/R2。

### Secrets（请拉起安全填写入口让我录入，不要让我把 Token 发进聊天框）
- `WARDROBE_API_BASE`：`<WARDROBE_API_BASE>`
- `WARDROBE_GRANT_TOKEN`：（本人手动录入）
- `EXPECTED_OAI_USER_ID`：（首次校验通过后锁定为我的站内用户 ID）

### Worker 规则
- 托管 `dist/dot` 静态资源。
- `POST /api/actions` 必须校验 `oai-authenticated-user-id === env.EXPECTED_OAI_USER_ID`，缺失或不匹配返回 403。
- 仅在 Worker 服务端注入 `Authorization: Bearer ${env.WARDROBE_GRANT_TOKEN}` 转发到 `${env.WARDROBE_API_BASE}`，前端和响应体绝不暴露 Token。
- 支持 `DOT_INTEGRATION.md` / `src/contract.ts` 定义的读写 actions，透传 `clientMutationId`、`expectedRevision`，正确映射 401/404/409/422/5xx。

### 验收项
1. 未配置 `WARDROBE_GRANT_TOKEN` 时页面展示未连接引导（不白屏）。
2. 配置后在 390×844 与桌面视口正常加载今日、衣橱、搭配、种草 4 个 Tab。
3. 验证修改单品属性、标记已穿、勾选打包清单、种草状态切换都能写入并读回。
4. 实测页面是否支持将指令直接回发至当前 Dot 对话；不支持时保持一键复制。
```
