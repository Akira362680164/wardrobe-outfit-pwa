# Wardora 域词表速查（自动生成）

> 本文件由 `scripts/generate-wardora-skill-refs.ts` 从 `packages/domain-catalog` 自动生成，禁止手工修改。

## 一、九大类与细类（`category` / `subcategory`）

| category ID | 中文名 | 可选 subcategory IDs |
| --- | --- | --- |
| `tops` | 上衣 | `t_shirt`(T恤)、`polo`(POLO衫)、`shirt`(衬衫)、`blouse`(女衫)、`vest`(马甲)、`sweater_knit`(毛衣/针织)、`hoodie_sweatshirt`(卫衣)、`suit_jacket`(西装)、`denim_jacket`(牛仔衣)、`baseball_jacket`(棒球服)、`jacket`(夹克)、`padded_fleece`(棉衣/羊羔绒)、`trench_coat`(风衣)、`overcoat`(大衣)、`down_jacket`(羽绒服)、`leather_jacket`(皮衣)、`fur`(皮草)、`cape`(斗篷)、`camisole`(吊带)、`tank_top`(背心)、`tube_top`(抹胸)、`other_tops`(其他上衣)、`hardshell`(硬壳冲锋衣)、`softshell`(软壳夹克)、`wind_shell`(轻量风壳)、`fleece_jacket`(抓绒衣)、`down_vest`(羽绒马甲)、`insulated_jacket`(化纤保暖夹克)、`raincoat`(雨衣)、`shirt_oxford`(牛津纺衬衫)、`shirt_dress`(正装衬衫)、`shirt_flannel`(法兰绒衬衫)、`shirt_linen`(亚麻衬衫)、`cardigan`(针织开衫)、`knit_turtleneck`(高领针织衫)、`knit_vest`(针织背心)、`sports_top`(运动速干上衣)、`base_layer`(功能打底衫)、`blazer`(休闲西装夹克)、`bomber_jacket`(飞行夹克) |
| `pants` | 裤子 | `jeans`(牛仔长裤)、`denim_shorts`(牛仔短裤)、`casual_pants`(休闲长裤)、`casual_shorts`(休闲短裤)、`sports_pants`(运动长裤)、`sports_shorts`(运动短裤)、`cargo_pants`(工装长裤)、`cargo_shorts`(工装短裤)、`suit_pants`(西装裤)、`leggings`(打底裤)、`leather_pants`(皮裤)、`other_pants`(其他裤子)、`hiking_pants`(徒步裤)、`shell_pants`(防水壳裤)、`softshell_pants`(软壳裤)、`ski_pants`(滑雪裤)、`thermal_pants`(保暖内裤)、`chinos`(斜纹棉裤)、`wide_leg_pants`(阔腿裤)、`joggers`(束脚裤)、`cycling_shorts`(骑行裤)、`swim_trunks`(泳裤) |
| `skirts` | 半身裙 | `pencil_skirt`(包臀裙)、`pinafore_skirt`(背带裙)、`tutu_skirt`(蓬蓬裙)、`a_line_skirt`(A字裙)、`pleated_skirt`(百褶裙)、`other_skirts`(其他半身裙)、`denim_skirt`(牛仔裙)、`wrap_skirt`(围裹裙)、`mermaid_skirt`(鱼尾裙)、`skort`(裙裤) |
| `one_piece` | 连体装 | `dress`(连衣裙)、`jumpsuit`(连衣裤)、`shirt_dress_onepiece`(衬衫裙)、`slip_dress`(吊带裙)、`knit_dress`(针织连衣裙)、`formal_gown`(礼服裙)、`romper`(连体短裤)、`swimsuit`(连体泳衣) |
| `shoes` | 鞋 | `high_heels`(高跟鞋)、`loafers`(乐福鞋)、`long_boots`(长靴)、`ankle_boots`(跟/短靴)、`flat_fashion_shoes`(平底时装鞋)、`sandals`(凉鞋)、`skate_shoes`(板鞋)、`canvas_shoes`(帆布鞋)、`sneakers`(运动鞋)、`driving_shoes`(豆豆鞋)、`clogs`(洞洞鞋)、`platform_shoes`(松糕鞋)、`slip_ons`(懒人鞋)、`snow_boots`(雪地鞋)、`casual_shoes`(休闲鞋)、`slippers`(拖鞋)、`other_shoes`(其他鞋类)、`hiking_shoes`(低帮徒步鞋)、`hiking_boots`(高帮登山靴)、`trail_running_shoes`(越野跑鞋)、`running_shoes`(跑步鞋)、`training_shoes`(训练鞋)、`approach_shoes`(接近鞋)、`derby_shoes`(德比鞋)、`oxford_shoes`(牛津鞋)、`chelsea_boots`(切尔西靴)、`rain_boots`(雨靴)、`ballet_flats`(芭蕾平底鞋)、`mary_janes`(玛丽珍鞋) |
| `bags` | 包 | `casual_sport_bag`(休闲/运动包)、`fashion_bag`(时装包)、`canvas_bag`(帆布包)、`waist_chest_bag`(腰/胸包)、`luggage`(箱包)、`clutch`(手拿包)、`backpack`(双肩包)、`other_bags`(其他包类)、`duffel_bag`(旅行驮包)、`tote_bag`(托特包)、`shoulder_bag`(单肩包)、`crossbody_bag`(斜挎包)、`daypack`(日用背包)、`hiking_backpack`(登山背包)、`briefcase`(公文包)、`suitcase`(行李箱) |
| `hats` | 帽子 | `baseball_cap`(鸭舌帽)、`beret`(贝雷帽)、`knit_hat`(毛线帽)、`sun_hat`(遮阳帽)、`headscarf_hat`(头巾帽)、`bucket_hat`(渔夫帽)、`flat_cap`(平顶帽)、`newsboy_cap`(报童帽)、`lei_feng_hat`(雷锋帽)、`fedora_hat`(礼帽)、`other_hats`(其他帽子)、`visor`(空顶帽)、`beach_hat`(宽檐草帽)、`balaclava`(巴拉克拉法帽) |
| `jewelry` | 首饰 | `bracelet_bangle`(手链/镯)、`ring`(戒指)、`brooch`(胸针)、`necklace`(项链)、`earrings`(耳饰)、`other_jewelry`(其他首饰)、`pendant`(吊坠)、`anklet`(脚链)、`cufflinks`(袖扣)、`charm`(串珠吊饰) |
| `accessories` | 配饰 | `watch`(手表)、`hair_accessory`(发饰)、`underwear`(内衣)、`socks`(袜子)、`tie`(领带)、`belt_chain`(腰带/腰链)、`scarf_shawl`(围巾/披肩)、`silk_scarf`(丝巾)、`gloves`(手套)、`glasses`(眼镜)、`other_accessories`(其他配饰)、`sunglasses`(太阳镜)、`bow_tie`(领结)、`thermal_gloves`(保暖手套)、`legwarmers`(腿套)、`wallet`(钱包)、`cardholder`(卡包)、`hair_tie`(发圈)、`neck_gaiter`(户外魔术头巾) |

## 二、颜色父色系（`colorFamily`）与标准色（`COLOR_CATALOG`）

| colorFamily ID | 中文名 | 包含标准色 |
| --- | --- | --- |
| `neutral` | 黑白灰系 | `黑`、`白`、`灰`、`深灰`、`浅灰`、`米白` |
| `earth` | 大地色系 | `米`、`卡其`、`棕`、`杏`、`驼`、`咖啡` |
| `red` | 红色系 | `红`、`酒红`、`砖红`、`珊瑚红`、`草莓红` |
| `pink` | 粉色系 | `粉`、`橘粉`、`玫红` |
| `orange` | 橙色系 | `橙` |
| `yellow` | 黄色系 | `黄`、`奶油黄` |
| `green` | 绿色及青色系 | `绿`、`橄榄绿`、`墨绿`、`薄荷绿`、`鼠尾草绿`、`青` |
| `blue` | 蓝色系 | `蓝`、`牛仔蓝`、`天蓝`、`藏青`、`宝蓝`、`雾蓝`、`钢铁蓝` |
| `purple` | 紫色系 | `紫`、`薰衣草紫` |
| `metallic` | 金属色系 | `金`、`银`、`铜` |

共 **41** 个标准色（历史 26 色顺序不变，后接扩展色）：
`黑`、`白`、`灰`、`米白`、`米`、`卡其`、`棕`、`蓝`、`牛仔蓝`、`绿`、`红`、`粉`、`深灰`、`杏`、`驼`、`咖啡`、`酒红`、`橙`、`黄`、`天蓝`、`藏青`、`橄榄绿`、`墨绿`、`紫`、`金`、`银`、`浅灰`、`奶油黄`、`橘粉`、`玫红`、`砖红`、`珊瑚红`、`草莓红`、`薄荷绿`、`鼠尾草绿`、`青`、`宝蓝`、`雾蓝`、`钢铁蓝`、`薰衣草紫`、`铜`

## 三、季节（`seasons`）

- `all`：四季
- `spring`：春
- `summer`：夏
- `autumn`：秋
- `winter`：冬

## 四、风格（`styles`）

- `casual`：休闲
- `sweet`：甜美
- `elegant`：优雅
- `commute`：通勤
- `outdoor`：户外
- `dinner`：约会/宴请
- `vacation`：度假

## 五、衣物状态（`status`）

- `active`：可穿
- `laundry`：清洗中
- `repair`：维修中
- `archived`：已归档
