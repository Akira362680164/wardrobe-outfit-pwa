# 私有衣橱：管理员批准的个人授权（2026-12-24）

## 运行模式

- 生产默认 `WARDROBE_AUTH_MODE=token-only`。此模式只提供健康检查、版本、`/api/agent/actions`、`/api/agent/ui/actions`、`/api/sync-version`、两组既有 Agent 私有图片 API 和 `/wardrobe/mcp`。普通账号注册、手机/邮箱/微信登录、验证码/密码重置、JWT 会话和 HTTP grant 管理接口均未注册；旧的非批准账号 grant 也不能访问这些 Agent 接口。
- 逻辑 owner 仍是原有 `users.id`。增加唯一且可空的 `agent_owner_key` 及 active personal grant 部分唯一索引（迁移 0030）作为服务器管理员内部简称，不是邮箱、用户名或密码，不生成手机/邮箱身份、密码、验证码、设备会话。使用现有外键和原有业务表，全部衣物、搭配、图片、旅行等继续依赖 owner 隔离，不引入同步副本。
- 每个 owner 只有一个当前有效的个人 token，Muse 对话、Muse 页面、Dot 对话、Dot 私有页面都使用相同 token 和同一份业务数据。所有客户端权限相同；`wardrobe:read` 是必要权限，写入和图片读取必须分别批准。
- 通用 `wdr_personal_…` 使用 32 字节随机令牌。旧 `wdr_muse_…` / `wdr_dot_…` 仅为旧账号兼容开发模式保留，私有生产不接受。只存 SHA-256 hash 和最少的管理信息（类别、授权标签、scopes、创建/最后使用/撤销时间）；令牌通过批准或轮换命令只输出一次，查询列表不返回明文或 hash。
- `WARDROBE_AUTH_MODE=accounts` 为旧应用开发兼容模式，非本次生产目标。它仍支持原来的注册、JWT 和账号 grant 管理，因此不得在私有生产中切换回去。老独立 App 使用用户名密码/微信的登录流程在 token-only 模式中**不可用**；如继续维护独立 App，需要调整为受控服务器端 Agent API 访问，不应把长效 grant 硬编码到 App 或网页里。
- 邮件/微信/JWT 依赖不影响 token-only 模式就绪判断；目前保留此前服务器密钥、模型以及共享 PostgreSQL/Caddy，不需要为这次切换重新配置邮件/微信，也不应删除共用基础设施。

## 管理员操作

仅在可信 SSH 运维环境运行，使用部署时已存在的服务器数据库环境。没有公开管理 HTTP、管理 MCP、管理员密码或第三方自动审批。管理员本人明确批准每位使用者的逻辑 ownerKey 及授权范围。

以下是已经批准之后的命令格式（示例别名，须替换为实际 approved owner；不要直接运行以创建真实账号）：

```bash
# 在 Wardora Docker Compose 目录执行
# 先生成一个仅本人可读的暂存文件接收一次性凭据。
# 注意：不要把这个 stdout 打印到助手聊天、日志或共享命令历史。
umask 077
secret_file="$(mktemp)"
docker compose -f compose.production.yaml exec -T wardrobe-api \
  node dist/cli/agent-owner.js approve approved-owner \
  wardrobe:read,wardrobe:write,images:read >"$secret_file"
chmod 600 "$secret_file"
# 将 accessToken 一次性贴入指定 Muse 服务端 Secrets，然后删除暂存文件。
```

- 同一 owner 的 Dot、Muse 均在各自服务端 Secrets 配置刚签发的相同 token，不得再次签发。
- 如果某个新 owner 需要只读：`approve approved-reader wardrobe:read`（该 token 所有客户端均只读）。
- 查询：`node dist/cli/agent-owner.js list [approved-owner]`（不含令牌或 hash）。
- 撤销：`node dist/cli/agent-owner.js revoke approved-owner GRANT_ID`。
- 轮换：`node dist/cli/agent-owner.js rotate approved-owner GRANT_ID`。轮换在单个事务中撤销旧 grant，再发行同一 owner、scopes 的新 grant；请在 Muse 和 Dot 两侧都更新服务端 Secrets 后继续操作。尚未提交的旧 grant 请求不会自动在新 grant 上恢复，旧 action receipt 与新 grant 隔离。若怀疑令牌泄漏，先撤销或轮换；已被客户端下载的图片不能回收。
- ownerKey 为 1–64 字符小写字母/数字及点、短横、下划线，不能使用令牌前缀。同一 owner 不得重复发行任何 active token，PostgreSQL 部分唯一索引提供独立防护。并发重复批准或轮换最多一次成功，另一个返回明确错误，不会改变原授权。
- `account_security_events` 记录 owner_created、grant_approved、grant_revoked、grant_rotated，只有 ID、scopes、label、来源、时间。操作员无法通过查询列表或审计读取令牌明文；若丢失一次性输出，用轮换重新签发，不能恢复原令牌。

## 验收

必须使用全新的本地隔离测试库。编译后在 `services/wardrobe-api` 工作目录：

```bash
NODE_ENV=test WARDROBE_AUTH_MODE=token-only \
  DATABASE_URL=postgresql://fixture@127.0.0.1:TEST_PORT/wardrobe_token_only_test \
  ../../node_modules/.bin/tsx tests/token-only-e2e.ts
```

该脚本拒绝非 loopback、非指定库名及非空库。真实 CLI 临时创建 synthetic owner，完成：
匿名注册和 grant 管理拒绝、旧未批准令牌无效、重复和并发批准、同一通用 token 访问两个经认证的私有 host、跨客户端共享实体、原图匹配、MCP tools/list 和 get_garment 读图、只读权限与跨 owner 拒绝、并发轮换、撤销、密码/身份/会话表无记录、数据库 token hash 和审计脱敏。测试代码不得输出令牌。

## 上线要点

从 8b2b2401 升级只需增加迁移 0030、部署新的 API/worker 镜像并确保生产 compose 使用 token-only。禁止修改其他服务、启动公开注册、创建默认用户或自动签发生产 token。先在隔离环境 smoke，再短暂切换衣橱 API/worker，保留现有业务库（若存在），验证公网 health/ready 200、signup/login/grants 404、未授权 Actions/MCP 401，验收当前生产身份/授权数。与当前身份授权方式改变时，原前端或 Agent 是否已部署必须分开如实验证。
