import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { personalAgentMcpTools } from "../services/wardrobe-api/src/agent/routes.ts";
import { uiMcpTools } from "../services/wardrobe-api/src/agent/ui-mcp.ts";

const checkMode = process.argv.includes("--check");
const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const fullScopes = ["wardrobe:read", "wardrobe:write", "images:read"];

const targets: Array<{ path: string; data: unknown }> = [
  {
    path: resolve(root, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"),
    data: personalAgentMcpTools(fullScopes),
  },
  {
    path: resolve(root, "docs/MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json"),
    data: uiMcpTools(fullScopes),
  },
];

let drift = false;
for (const target of targets) {
  const rendered = JSON.stringify(target.data, null, 2) + "\n";
  if (checkMode) {
    let existing = "";
    try {
      existing = readFileSync(target.path, "utf8");
    } catch {
      drift = true;
      console.error(`Missing MCP schema file: ${target.path}`);
      continue;
    }
    if (existing !== rendered) {
      drift = true;
      console.error(`Out-of-date MCP schema file: ${target.path}`);
    }
  } else {
    writeFileSync(target.path, rendered, "utf8");
    console.log(`Exported ${(target.data as unknown[]).length} tools -> ${target.path}`);
  }
}

if (drift) process.exit(1);
if (checkMode) {
  console.log(
    `MCP tool schemas are up to date (full=${(targets[0]!.data as unknown[]).length}, ui=${(targets[1]!.data as unknown[]).length}).`,
  );
}
