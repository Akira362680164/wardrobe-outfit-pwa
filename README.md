# 衣橱识别与穿搭推荐 PWA

AI agent 修改本项目代码前，必须先读取并遵守根目录 `AGENTS.md`。Claude Code 看 `CLAUDE.md`，MiniMax Code 看 `MINIMAX.md`，二者都只作为入口提示。

手机优先的衣橱管理、穿搭推荐和买前评估 App。登录后的衣橱数据和图片只保存到项目服务器，客户端不持久化业务缓存；MiniMax Key 由用户在 App 内填写并保存在手机本机。

## 功能

- 拍照或上传衣物照片
- 由后端临时使用用户本机 MiniMax Key 调用 MiniMax，生成衣物标签候选
- 手动确认衣物类别、颜色、季节、风格、地点和状态
- 按地点、类别、季节筛选衣橱
- 输入目的地、活动、天气和风格偏好后生成 3 套穿搭
- AI 推荐优先接入实时天气检索；实时天气不可用时使用用户手动确认的天气和温度
- AI 衣橱诊断：识别重复、缺口、闲置和可复用套装
- 买前评估：上传淘宝图、商品截图或试穿自拍，判断是否重复、是否值得买、适合什么场景
- AI 试穿预览：由 M3 规划画面、image-01 生成图片，并用 M3 做结果质检
- 登录后从服务器读取完整衣橱，写入等待服务器事务确认
- Android WebView 本机运行，通过配置的线上 API 读写，不依赖家里电脑或局域网服务

## Wardora AI 衣橱 Skill

面向现行 Wardora Agent（Muse / Dot）的通用业务规范（已脱敏，单一主路由 + 按需 Playbook + 源码自动生成速查）：

- [主路由 Skill](skills/wardora/SKILL.md)：意图路由与全局硬纪律（权限门控、幂等、修订号、权威回读、隐私与停用字段）。
- 按需 Playbooks：[入库与找图质检](skills/wardora/playbooks/intake-imagery.md) · [词表与待核对闭环](skills/wardora/playbooks/catalog-review.md) · [穿搭/种草/打包/生图](skills/wardora/playbooks/outfits-wishlist-packing.md) · [日期天气与城市覆盖](skills/wardora/playbooks/weather-location.md) · [GitHub Release 自升级](skills/wardora/playbooks/self-upgrade.md)。
- 统一发布平台：[RELEASE_INSTALL.md](docs/RELEASE_INSTALL.md)（标准 7 资产清单、云端一键拉取部署与 Muse/Dot 一句话对齐）。
- 自动生成速查：[工具清单与权限](skills/wardora/references/tool-cheatsheet.md) · [域词表枚举](skills/wardora/references/catalog-enums.md)（由 `npx tsx scripts/generate-wardora-skill-refs.ts` 导出，`--check` 校验漂移）。

这些文档不包含个人衣物、授权凭据或私有平台运行配置；工具能力和账号访问范围以实际授权为准。

## 本地运行

```bash
npm install
npm run dev
```

同时启动 `services/wardrobe-api`，并通过 `NEXT_PUBLIC_WARDROBE_API_BASE_URL` 指向 API；打开 `http://localhost:3000`。

## Android 本机运行

Android 版本使用 Capacitor 打包静态前端到 APK。业务数据和图片只从线上 API 读写；选图、裁切、缩略图和 AI 识别结果在提交前仅存在当前页面内存。MiniMax Key 在 App 的「设置」页填写并保存在手机本机，不写进 APK；AI 请求会临时经线上 API 代调 MiniMax，服务器不保存 Key。

```bash
npm run android:sync
npm run android:open
```

生成调试 APK：

```bash
npm run android:apk
```

构建 APK 需要本机安装 Android Studio、Android SDK 和 JDK。

## MiniMax 设置

在 App 的「设置」页填写：

- API Host：`https://api.minimaxi.com`
- 推荐模型：`MiniMax-M3`
- 回退模型：`MiniMax-M2.7`
- API Key：你的 MiniMax Key

衣物打标、套装基础信息和当前展示增强类 AI 功能由后端代调 MiniMax，统一维护提示词和解析规则。已下线的旧穿搭推荐、天气判断、买前评估和试穿预览前端直连实现不再保留。

## 验证

```bash
npm run typecheck
npm run test:logic
npm run build
```
