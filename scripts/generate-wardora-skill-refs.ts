import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  COLOR_CATALOG,
  COLOR_HUE_GROUPS,
  GARMENT_CATEGORY_CATALOG,
  GARMENT_STATUS_LABELS,
  SEASON_CATALOG,
  STYLE_CATALOG,
} from "../packages/domain-catalog/src/index.ts";
import { personalAgentMcpTools } from "../services/wardrobe-api/src/agent/routes.ts";

const checkMode = process.argv.includes("--check");
const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const outDir = resolve(root, "skills/wardora/references");

function scopeBadge(name: string, readOnlySet: Set<string>, rwNoImgSet: Set<string>): string {
  if (readOnlySet.has(name)) return "`wardrobe:read`";
  if (rwNoImgSet.has(name)) return "`wardrobe:read + wardrobe:write`（传图时另需 `images:read`）";
  return "`wardrobe:read + images:read`（写入另需 `wardrobe:write`）";
}

function requiredList(schema: Record<string, unknown> | undefined): string {
  const req = Array.isArray(schema?.required) ? (schema.required as string[]) : [];
  return req.length ? req.map((r) => `\`${r}\``).join(", ") : "无";
}

function buildToolCheatsheet(): string {
  const readTools = personalAgentMcpTools(["wardrobe:read"]);
  const rwNoImgTools = personalAgentMcpTools(["wardrobe:read", "wardrobe:write"]);
  const fullTools = personalAgentMcpTools(["wardrobe:read", "wardrobe:write", "images:read"]);
  const readSet = new Set(readTools.map((t) => t.name));
  const rwNoImgSet = new Set(rwNoImgTools.map((t) => t.name));

  const lines: string[] = [
    "# Wardora MCP 工具速查（自动生成）",
    "",
    "> 本文件由 `scripts/generate-wardora-skill-refs.ts` 从 `personalAgentMcpTools()` 自动生成，禁止手工修改。",
    "> 实际可用工具与完整参数校验以服务端 `tools/list` 和 `docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json` 为准。",
    "",
    `- 只读授权（\`wardrobe:read\`）：**${readTools.length}** 个工具`,
    `- 读写无图授权（\`wardrobe:read + wardrobe:write\`）：**${rwNoImgTools.length}** 个工具`,
    `- 全量授权（\`wardrobe:read + wardrobe:write + images:read\`）：**${fullTools.length}** 个工具`,
    "",
    "| 工具名 | 通道 | 权限 | 必填参数 | 说明 |",
    "| --- | --- | --- | --- | --- |",
  ];

  for (const tool of fullTools) {
    const channel = tool.name.includes("_") ? "legacy" : "modern";
    const req = requiredList(tool.inputSchema as Record<string, unknown> | undefined);
    const scope = scopeBadge(tool.name, readSet, rwNoImgSet);
    const desc = String(tool.description ?? "").replaceAll("\n", " ").replaceAll("|", "\\|").trim();
    lines.push(`| \`${tool.name}\` | ${channel} | ${scope} | ${req} | ${desc} |`);
  }

  lines.push("");
  return lines.join("\n");
}

function buildCatalogEnums(): string {
  const lines: string[] = [
    "# Wardora 域词表速查（自动生成）",
    "",
    "> 本文件由 `scripts/generate-wardora-skill-refs.ts` 从 `packages/domain-catalog` 自动生成，禁止手工修改。",
    "",
    "## 一、九大类与细类（`category` / `subcategory`）",
    "",
    "| category ID | 中文名 | 可选 subcategory IDs |",
    "| --- | --- | --- |",
  ];

  for (const cat of GARMENT_CATEGORY_CATALOG) {
    const subs = cat.subcategories.map((s) => `\`${s.id}\`(${s.label})`).join("、");
    lines.push(`| \`${cat.id}\` | ${cat.label} | ${subs || "无"} |`);
  }

  lines.push(
    "",
    "## 二、颜色父色系（`colorFamily`）与标准色（`COLOR_CATALOG`）",
    "",
    "| colorFamily ID | 中文名 | 包含标准色 |",
    "| --- | --- | --- |",
  );
  for (const g of COLOR_HUE_GROUPS) {
    lines.push(`| \`${g.id}\` | ${g.label} | ${g.colors.map((c) => `\`${c}\``).join("、")} |`);
  }

  lines.push(
    "",
    `共 **${COLOR_CATALOG.length}** 个标准色（历史 26 色顺序不变，后接扩展色）：`,
    COLOR_CATALOG.map((c) => `\`${c.value}\``).join("、"),
    "",
    "## 三、季节（`seasons`）",
    "",
    SEASON_CATALOG.map((s) => `- \`${s.value}\`：${s.label}`).join("\n"),
    "",
    "## 四、风格（`styles`）",
    "",
    STYLE_CATALOG.map((s) => `- \`${s.value}\`：${s.label}`).join("\n"),
    "",
    "## 五、衣物状态（`status`）",
    "",
    Object.entries(GARMENT_STATUS_LABELS).map(([k, v]) => `- \`${k}\`：${v}`).join("\n"),
    "",
  );
  return lines.join("\n");
}

const files: Array<[string, string]> = [
  ["tool-cheatsheet.md", buildToolCheatsheet()],
  ["catalog-enums.md", buildCatalogEnums()],
];

mkdirSync(outDir, { recursive: true });
let drift = false;
for (const [name, content] of files) {
  const target = resolve(outDir, name);
  if (checkMode) {
    let existing = "";
    try {
      existing = readFileSync(target, "utf8");
    } catch {
      drift = true;
      console.error(`Missing generated skill reference: ${target}`);
      continue;
    }
    if (existing !== content) {
      drift = true;
      console.error(`Out-of-date generated skill reference: ${target}`);
    }
  } else {
    writeFileSync(target, content, "utf8");
    console.log(`Generated ${target}`);
  }
}

if (drift) process.exit(1);
if (checkMode) console.log("Wardora skill references are up to date.");
