# Muse Space 私有图片投影路径回填（行为等价参考，不是原始 diff）

## 起因与范围
已部署的本人 Muse 实际工程交接确认：缓存为了瘦身保留 {assetId,expiresAt,isPrimary,...}，遗漏了前端消费的 thumbUrl/originalUrl。于是有真实图片记录的卡片显示「照片待刷新」，即使真实后端 getWardrobeImage 正常也无法渲染。这不是对象存储损坏、Token失效或用户需要重新上传的证据。本人的宿主已经修复；该实现是按照本人实际报告的行为及本仓库的真实 ui-read.ts、ImageRef DTO、host route 重构的独立参考函数，**不是从私人 Muse 空间导出的逐字源代码**，未在真实 Muse 宿主执行。另一账户先检查现有实现是否已经兼容，若已修复则跳过该阶段，不能覆盖宿主差异。

## 如何适配当前 Space
- 沿用现有私有 Space、连接器 Secure Vault、数据表、缓存、同步发布及客户端异步 actions，禁止创建新空间或绕过已认证身份/权限。Muse Page/Space 不可假定能直接同步调用个人连接器。
- **服务端现有读响应返回前**，在当前 owner/space/installation 认证、数据范围、images:read 和可信已安装连接器关联已经通过时，才调用参考文件 `repairAuthenticatedReadResponse`。参数 `imagesAuthorized: true` 必须来自宿主实际已验证的图片权限，绝不信任客户端传入标志。根据实际 server dispatcher 使用同等逻辑，而不是盲目上传为浏览器 JS 或新建 action。现有业务 error envelope（包括 HTTP200 时 isError/structuredContent.error）不得换成成功；参考函数接收已经归一化的 {data} 或 {error}。
- 只补缺失的 ImageRef 字段，不改持久缓存、owner、syncVersion、revision、颜色、天气、可选 measurements 或任何业务值。实际相对路径为 `./wardrobe-assets/<resource>/<entityId>/<assetId>/<variant>`；resource 只允许 garments/outfits/wishlist，entityId 和 assetId 是相符 UUID，variant 正好 thumbnail/original。身份无效的图片只显示占位。保留存在且合法匹配同一资源、实体和图片资产的原路径；现有合法 mount 必须从服务端固定配置传入而不是接受 URL 参数。外域 URL、凭据、query/fragment、HTML/svg、其他实体路径或错误标识不可作为图源。
- listGarments/getGarment 的 images、listOutfits/getOutfit 的 coverImage、listWishlist/getWishlistItem 的 images 均依该真实 DTO 各自 ID。getToday 权威 DTO 本身只含 itemIds，若宿主明确把某个 garment 对象嵌入 today/plan/backups/worn/push，则用品类对象自身的 ID 修复其 images（参考仅适配显式 garments/garment/items[].garment）。真实宿主其他形状要先确认对象归属再调用 `repairEntityImageRefs`；绝不按任意对象递归猜测。latestPush.collageImage 路径只有既有实际已校验的 resource/entityId 归属可用于补回，参考函数接收 `getVerifiedPushCoverBinding` 来表达宿主既有信息，缺少归属则保持占位；不得凭 outfitId 或 push.id 猜测。若已有合法路径，请用宿主刚核验的绑定让参考函数原样保留。
- 此函数不会访问数据库、请求上游、修改 cache、放开路由、生成真实 assetId 或凭据。不能用“有路径”代替“该资产有对应版本字节可用”的验收。缺任何组件能力时停在占位并明确阻塞。

## 保留现有二进制图片路由安全边界
现有私有 `GET ./wardrobe-assets/...` 处理器必须继续执行可信 owner/space 校验、当前有效权限和实体/资产绑定验证。缓存键是在已隔离的 owner+space 范围内的 (resource,entityId,assetId,variant) 四元组；不要只查 assetId、把 A 的实体名套 B 的图，勿允许删除/解绑/其他 owner 的数据回读，勿放宽访问或绕过绑定。`images_cache` 现有 bytes/base64、mimeType、sha256、assetId、variant 按原格式使用；发布缓存前 decode 验证真实 bytes、byteLength、SHA-256，核对与实际 tool 返回 resource/entityId/assetId/variant 一致。
- 缩略图向权威 MCP getWardrobeImage 请求 variant=thumbnail 并将后端原生 WebP 字节原样放入该键；禁止重新裁图、用原PNG假冒thumb、修改 MIME、错把base64字符串当字节或误将图块当整图。合法后端兼容路径明确指 original 时，应从其真实 original 键取值，不是假装是 thumbnail。
- 页面无法触发 Agent，**原图必须与缩略图一起在发布投影前预同步**（包含衣物轮播每张、种草图、套装封面和已绑定推荐图；首次、手动、增量均补缺），仅用真实 getWardrobeImage 每块最多1MiB 并用 nextOffset、expectedSha256 连续取回，逐块和总长度/hash 验证后组装；支持现存8MiB录入图片。宿主报告其实际 JSON 安全上限约10MiB（较大约12MiB失败），分块传递、逐批预缓存而非把大量原图/base64拼进单个超大请求；已验证且版本相同的缓存复用，宿主不支持分块写入则明确记录阻塞，不绕过上限。不可把 token/ref/图片外发。
- 只接受实际已允许的 JPEG/PNG/WebP 二进制 MIME 与一致内容；不提供 HTML、SVG、重定向、外部 URL 或带秘密的链接；无对应当前缓存、被删/解绑、无授权应返回既有结构化 not_found/not_connected，不能把任意200 HTTP/假占位图片当成功。现有 pruneImages 机制保留，publishWardrobeProjection 原 replace 全量与 upsert/deletions 增量发布语义不变。未拿到对应原图时不能让该键返回另一个变体的 bytes。
- 不需要迁移、重置缓存、重新入库、批量重处理已有衣物、重新授权、申请新Token或增设定时任务。本人已修复宿主则只做只读回归，不重复安装参考代码。

## 可执行离线测试与实际宿主只读验收
`node --test ensure-image-urls-reference.test.mjs` 为合成 UUID/DTO 的本地参考实现测试：合法路径不改、缺失补回、错误ID/外链/错归属拒绝、实体各自ID、嵌套单品、无图授权不处理、原响应错误/写 action 不改、业务版本/weather/measurements等字段不会丢失。
实际适配后由现有权威只读查询+既有图片缓存读取检查：当前 owner 的已有 DTO 含可用路径、返回 MIME/长度/sha 对应实际资产；列表缩略图、详情轮播全部原图和真实拼贴均从已预同步缓存可见，无 Agent 临时取图；任何缺失变体必须报图片待同步（无合格源图才是待补），不能以有路径或可见缩略图宣称完全同步；用全合成测试 fixture 核对错误或脱离绑定的路由拒绝，不修改真实用户数据。报告已核实的当前图片/路径数量（若 owner 同意），不要输出身份/图片数据/哈希以外秘密；不可声明仅本地参考函数测试就是正式 Muse 验收。
