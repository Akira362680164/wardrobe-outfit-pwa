# Wardora 私有 Agent / Space 完整业务闭环（39 工具）
本版本保留既有34工具的所有名称与旧可用参数，增加5个明确写操作。正式部署前不要假称新接口已生效；后端发布后先对同一私有连接器刷新真实 tools/list，确认 full owner 39、只读16、无图片权限但读写33，使用附件唯一完整 JSON schema。既有 owner、唯一 Token、Secure Vault、业务数据、天气、成衣实寸及异步缓存保持原位不动。

## 1. 单品参考图/合格主图
新 appendGarmentImage：garmentId、expectedRevision、clientMutationId、makePrimary（默认false）、image。image 是 mimeType（JPEG/PNG/WebP）、标准 base64（解码≤8MiB，禁止 data: URL/外部路径）、可选 provenance。只接收已经实际拥有/得到合法授权并审核合格的图，不要用路径假装已传输。provenance 依据正式 ImageProvenance schema：official_product 或 verified_retail 需公开确证 sourceUrl，可附 note/checkedOn；owner_photo 为本人实拍；ai_reconstruction 必填忠实还原说明；ai_generated_outfit 只用于AI套装封面。不伪造来源、款号、色号；后端验证结构不替代真实官网核验。禁止上传证件、人脸、住址等与任务无关的隐私及密钥。
- 新建高质量主图先通过旧 create_garment（可选 image.provenance）创建一个真实 garment；查最新revision，再追加原始单品证据 makePrimary=false。一件已有绑定图设主图用现有 setPrimaryImage；需要新合格图用 appendGarmentImage makePrimary=true。旧图片及来源按 assetId 保留；首次没有图的 append 自动为主图，不用坏图填第一张。
- 成功统一回 {item:Garment,syncVersion}，item.images[] 真实 isPrimary 与 provenance；校验原图与 distinct WebP thumbnail 返回、图源标签，原主图仍可读。
- 真实源缺失时先录属性待补；不要删掉旧衣物或重新 create、新建第二条记录。源图误抠/白边/倾斜是素材缺陷，找可靠同款或忠实还原；裁切显示 CSS 只能解决透明留白和完整显示，不能修复错误像素。

## 2. 套装收藏：AI效果图和实拍
先从 getGarment/getWardrobeImage 查询本人的真实衣物，按需分块验证原图 SHA256；用户请求AI试穿/套装效果图时，仅用本人已有合法参考和订阅授权生图能力。生成忠实穿搭，不能替换主体、改衣物款式、混入没有的商品。
- createOutfit：name、scene?、source（ai_generated 或 real_photo）、itemIds（本人真实唯一衣物 UUIDs，至少1）、coverImage?（原图 mimeType/base64/provenance，可选）、clientMutationId。AI效果图的 coverImage.provenance.kind=ai_generated_outfit 并说明实际 AI 生成依据；实拍为 owner_photo。原图+独立缩略图保留，source 与封面来源不能冲突。收藏不自动写日历、不标记已穿。
- 返回 {item:SavedOutfit,syncVersion}；getOutfit、按 source 的 listOutfits、详情原封面/真实单品自然拼贴全部从同一权威记录读取，无封面也可保存实际关联套装。只有当实际来源适用才能勾选AI或实拍，不用虚构图片填充。要选中日历使用原 adoptRecommendation；新版能确认/取消该 UUID 关联套装实际穿着。

## 3. 种草 & 购买
- createWishlistItem：name/category/colors 必填；可选 subcategory/seasons/styles/temperatureRange/material/price/notes/productUrl/productColorName/productColorCode/assessment/image；clientMutationId。商品来源 public HTTPS，原图同上，现有风格/颜色/图片标准适用。初始 interested。assessment 可包括 score(0–100)、verdict、summary、matchReasons、conflictReasons、similarOwnedItemIds、suggestedOutfits（每个 title/itemIds/reason），只能根据本人真实现有衣物UUID、图片和证据给出结论。资料不足标unknown，不伪造匹配。
- getWishlistItem/listWishlist 验证读回及状态、图源、真实已拥有单品匹配。新的评估可通过 updateWishlistItem.patch.assessment + expectedRevision 写回；仅覆盖此次实际评估，不重建或改变无关字段。
- 本人确认买到后 setWishlistStatus(id,expectedRevision,status:purchased,clientMutationId) 只将现有记录转换为一件新衣物一次，保持图绑定/来源/原种草数据，内部兼容位置字段无须询问或填写（无传统位置时走 home 默认）。已转换再次确认不能重复建衣物。种草阶段不把推荐尺码当真实购入尺寸，到手后才可按实际成衣尺码记录实寸。已有衣物重复则先核对而非再购买转入。

## 4. 旅行清单
upsertPackingList：新建不传 tripSlug/expectedRevision，给标题 title、startDate/endDate（ISO日期）、真实 locationSummary?、items?、clientMutationId。它创建本人 Wardora 内的打包清单，不访问/改变外部旅行档案或预订；用本人已确认真实行程作参考。现有清单必须传实际 listPackingLists 返回的 tripSlug 和 getPackingList revision，再提供要修改的字段。items 是增量 upsert：新增省略 id；编辑既有项传实际 id；garmentId? 必须真实本人UUID，null 解除关联，省略则保留旧关联；label?（手动项必须有名称），dateKeys?（在旅行起止范围内）、category?、checked?。省略 checked 保留已勾状态；只通过明确 removeItemIds 删除指定项，勿把缺失项当删除。同一修改 clientMutationId 重试保持一致。返回 {list:PackingList,syncVersion}，继续现有 togglePackingItem 勾选，并由 getToday.nextTrip 自动显示已勾/总数。无必要不得创建重复清单或补编旅行日期。

## 5. 主计划 + 两套备选的一次保存
setDailyRecommendations(date,primary,backups[正好2],expectedPlans,replaceExisting?,clientMutationId)。每个 choice 含 title、scene?、itemIds（真实唯一本人衣物UUID）、可选已保存 outfitId（三者真实成员必须彼此符合）。主+2备选需为不同搭配。先用 getToday 核对当前所有主备计划的 id/revision，构建 expectedPlans:[{planId,expectedRevision}]，空日必须传[]。如果已有未确认的计划，仅在本人同意替换时给 replaceExisting=true（已有手工计划不得无意覆盖）。若已有确认穿着或记录变更则工具拒绝；不删除实穿历史。一次写同一事务，任一无效、版本变化、网络失败或第三套保存失败不应留下半套计划；重试同一个ID并回读。返回真实 {primary,backups,syncVersion}。用户随后可 swapBackup、markWorn、cancelWorn 或依据当天安排调整，保留原日历逻辑。天气独立于衣橱版本，仍优先权威 getToday。

## 6. 缓存、边界、既有数据与验收
所有图片上传新接口都要求 wardrobe:read+wardrobe:write+images:read，图文件允许标准 base64 解码最多8MiB；12MiB 较宽 JSON 仅供3个批准的图上传动作，其他UI普通动作保持128KiB参数限制，MCP/HTTP 两宿主共享同一 receipt，真实源图片按已有 1MiB 分块 getWardrobeImage 回读。Muse 本人的连接器可直接传图片 bytes，平台若另有更低输入限制则如实报告；不能绕过平台、将签名链接代替原生图或把私图外传。发布缓存只获取实际 thumbnail WebP及按需 original，不让大批原图base64进普通 outbox；在原权限已验证的宿主内处理，更新 getGarment/Outfit/Wishlist/Packing/Today 缓存并按既有版本原子发布和路径/绑定检查，缓存新可选 provenance、官方色名/色号、实寸等原样保留。
按本轮明确要求，正式升级验收后本人 Muse 再逐件重新识别分类/颜色及已授权的缺失属性和图质；保留所有实体ID、真实原图/新旧来源、价格、历史、实寸和授权，明确记录实际完成/待核数量。两人的独立账号分别操作自身数据。不生成新的定时任务，不擅自重建或清空，不能将本地合成测试冒充实际 Muse 已发布或已重新识别。

## 7. 待核对真实闭环
见 MUSE_GARMENT_REVIEW_WORKFLOW.md。高置信直接入库，真实影响搭配的不确定项才设置 pending；旧 flag 不凭空编原因，不批量清。

## 2026-12-25 候选决策卡 v2
见 MUSE_GARMENT_REVIEW_CHOICES_20261225.md。原39工具不变，reviewIssues 可选 candidateDetails/aiConfidence/ownerNote，旧候选字符串兼容；真实无置信数字不编，选候选保存实际 canonical 字段，其他说明保留 pending。
