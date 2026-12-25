# Wardora：可选成衣实寸（JSONB additive contract）

## 录入原则

此字段仅用于记录**成衣的实际几何尺寸**，不是人体尺寸或品牌推荐身高/体重/胸围尺码。衣物照片自身没有厘米标尺，不能据像素猜测。没有可信数据就省略整个 `measurements`，不影响图片、颜色、款式、现有入库和后续搭配。不需要用户为了填表而补拍照片或强制测量。

个人 Agent 录入衣物时：从订单或用户陈述核实品牌、官方货号/款号、**实际购买尺码**（不是推荐尺码），访问品牌官方公开商品详情/对应尺码表或用户提供官方表格，核对同一商品/同一款式性别/变体及同一实际购买尺码。必须明确是 `garment measurements / product measurements / 成衣实寸 / 平置き寸法 / 商品実寸`；不是 `body measurements` 或适穿范围。官方表若找不到、只有人体尺码表、尺码/款号有歧义、仅根据照片估算，不写 measurements。用户明确提供真实成衣物理测量值时可用本人实测来源。服务器校验结构、范围、来源声明；不会自动抓网页或独立证明来源真假，Agent 必须实际核验才可写入。

## 数据契约

原 `create_garment` 的 `payload.measurements` 和 `updateGarment.patch.measurements` 均新增可选对象。数字为实际 cm，不附单位字符串；至少一个合规字段。字段没找到就省略，不填 0/猜测默认值。官方来源必须有实际购买 `sizeLabel` 以及公开HTTPS成衣表URL；货号 `productCode` 能核对就记录。本人实测可不知购买尺码。CheckedOn 日期格式 YYYY-MM-DD，notes 可记录实际量法（例如平铺、不拉伸、官方定义），不把人工猜测当实测。公开链接不能含账号密码、token、签名或私人凭据，后端只保存、不请求链接。不是像素尺寸。

示例（合成数据、不可当实际商品）：
```json
{
  "sizeLabel": "M",
  "productCode": "SYNTHETIC-2026-01",
  "source": {
    "kind": "official_garment_chart",
    "url": "https://brand.example.invalid/product/synthetic-2026-01#size",
    "checkedOn": "2026-12-24",
    "notes": "该款实际购买M码，官网明确为成衣平铺实寸；胸围同时提供整圈和平铺宽。"
  },
  "dimensionsCm": {
    "garmentLength": 98.5,
    "shoulderWidth": 44,
    "chestCircumference": 114,
    "chestFlatWidth": 57,
    "sleeveLength": 62
  }
}
```
本人实测：`{"source":{"kind":"owner_measured","notes":"衣物平铺，不拉伸，软尺实测"},"dimensionsCm":{"garmentLength":72.5,"chestFlatWidth":51}}`。

| 类别 | 可选明确成衣字段（cm） |
|---|---|
| 上衣/外套/连衣裙/连体 | garmentLength（衣长）, shoulderWidth（肩宽）, chestCircumference（整圈胸围）, chestFlatWidth（平铺胸宽）, sleeveLength（袖长） |
| 裤/裙/连体 | waistCircumference / waistFlatWidth, hipCircumference / hipFlatWidth, pantsOutseam（裤外侧长）, pantsInseam（裤内侧长）, skirtLength（裙长） |
| 鞋 | shoeInsoleLength（鞋内长）, shoeOutsoleLength（鞋外底长）, shoeWidth（鞋宽）, bootShaftHeight（靴筒高）, heelHeight（鞋跟高）；**不是适合脚长** |
| 包 | bagWidth, bagHeight, bagDepth, strapLength |
| 帽/首饰/配饰 | hatInnerCircumference（帽子实际内圈）、accessoryLength / accessoryWidth（配饰本身） |

全字段范围、必填/可选/可空以实际 tools/list JSON Schema 和服务端严格验证为准。胸围整圈/平铺胸宽分别保存真实原口径，不自动乘2；裤长/内长、鞋内长/外底长分开，不跨类别比较不同含义的长度。服务端仅接受 official_garment_chart / owner_measured 两类来源，拒绝 body_size_chart、visual_inference、unknown keys/空对象/不合理数字。商品名/链接不等于已核证实寸。

## 更新、投影与兼容

- `create_garment` 保持原参数、照片、UUID和幂等，不增加新工具。
- `updateGarment({id,expectedRevision,clientMutationId,patch:{measurements:...}})` 将对象作为完整替换；若只需补某一项，先读取现有完整 measurements、合并已确认字段再提交，保留原正确来源。不要把两个不同来源的实寸混成同一个假官方来源；如需换来源，明确说明实际测量依据再替换。省略字段保留旧值；只有显式 `measurements:null` 才清除。旧 UI/旧 REST full payload 更新省略该字段也保留已存数据。
- `getGarment/listGarments` UI DTO 有数据才包含 measurements。旧客户端可直接忽略未知可选字段，旧调用和所有34工具仍有效，无额外鉴权、无新scope。Legacy get_garment/list_garments 的原 JSONB payload 结构自然包含该键（如果存在）。
- Muse Agent 重新发现同一已安装连接器的当前 tools/list（无需更换 token 或账户），按最新 schema 接收 optional measurements，在既有 staging/atomic projection 中保留完整对象、未知字段兼容、删除时正确移除。现有 outbox/revision/syncVersion、图片缓存、权限、个人数据全部保持。不要建立第二数据库。
- 页面详情仅有符合结构的来源数据才显示实寸卡。拼贴只使用相关类别对应的明确实寸字段微调原已验收画框，比例限 0.88–1.10；不是精确物理比例尺。上衣/连体用衣长、裤用裤外长、裙用裙长、长靴用靴筒高/一般鞋用鞋外底长、包用包高；人体数据、胸围/平铺宽、鞋内长或链长不拿来直接当图像高度。缺失完全回退原分类/画框规则；保持透明原图 intrinsic ratio、语义配饰、小压大、鞋原基准缩12%、旋转后的bbox安全边界和真实点击。

## QA/安全

无需数据库DDL，沿 garments 已有 owner-scoped JSONB Payload 结构，不清除任何旧记录。校验、写入、revision/幂等及同步使用原事务。所有测试只使用独立 fresh Postgres 与合成图/账号。生产只读验证现有两位用户授权和天气、读路径与34个工具；不往真实账户录入测试衣服。
