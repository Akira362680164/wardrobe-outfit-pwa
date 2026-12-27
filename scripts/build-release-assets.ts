import { createHash } from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

interface ReleaseVersionConfig {
  releaseVersion: string;
  minBackendVersion: string;
  minClientVersion: string;
  skillVersion: string;
  repo: string;
}

function parseArgs(argv: string[]) {
  const args = { check: false, outDir: join(ROOT, "release-dist"), tag: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--check") args.check = true;
    else if (a === "--out" && argv[i + 1]) args.outDir = resolve(argv[++i]!);
    else if (a === "--tag" && argv[i + 1]) args.tag = argv[++i]!.trim();
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function readReleaseConfig(): ReleaseVersionConfig {
  const config = JSON.parse(readFileSync(join(ROOT, "release-version.json"), "utf8")) as ReleaseVersionConfig;
  if (!/^v\d+\.\d+\.\d+$/.test(config.releaseVersion)) {
    throw new Error(`Invalid releaseVersion in release-version.json: ${config.releaseVersion}`);
  }
  return config;
}

function verifyVersionConsistency(config: ReleaseVersionConfig, explicitTag?: string) {
  if (explicitTag && explicitTag !== config.releaseVersion) {
    throw new Error(`Tag ${explicitTag} does not match release-version.json (${config.releaseVersion})`);
  }
  const backendReleaseTs = readFileSync(join(ROOT, "services/wardrobe-api/src/release-info.ts"), "utf8");
  if (!backendReleaseTs.includes(`releaseVersion: "${config.releaseVersion}"`)) {
    throw new Error(`services/wardrobe-api/src/release-info.ts does not match ${config.releaseVersion}`);
  }
  const skillMd = readFileSync(join(ROOT, "skills/wardora/SKILL.md"), "utf8");
  if (!new RegExp(`^version:\\s*${config.releaseVersion.replaceAll(".", "\\.")}\\s*$`, "m").test(skillMd)) {
    throw new Error(`skills/wardora/SKILL.md frontmatter version does not match ${config.releaseVersion}`);
  }
  // Ensure zero runtime /v7/weather code paths remain in backend src/
  const weatherFiles = walkFiles(join(ROOT, "services/wardrobe-api/src"));
  for (const file of weatherFiles) {
    if (!/\.(ts|js|mjs)$/.test(file)) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
      if (line.includes("/v7/weather")) {
        throw new Error(`Deprecated /v7/weather code reference found at ${relative(ROOT, file)}:${idx + 1}`);
      }
    }
  }
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sanitizeScanDir(dir: string, allowHostingPlaceholder = false) {
  const forbiddenPatterns: Array<{ name: string; re: RegExp }> = [
    { name: "private_key", re: /BEGIN (OPENSSH |EC |RSA )?PRIVATE KEY/ },
    { name: "jwt", re: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/ },
    { name: "private_dot_domain", re: /bonnyflair18\.chatgpt\.site/ },
    { name: "personal_token", re: /wdr_personal_[A-Za-z0-9_-]{43}/ },
    { name: "real_qweather_host", re: /[a-z0-9]{6,}\.re\.qweatherapi\.com/ },
  ];
  for (const file of walkFiles(dir)) {
    const rel = relative(dir, file);
    if (rel.endsWith(".apk")) throw new Error(`Forbidden APK in release staging: ${rel}`);
    if (/(^|\/)\.env$/.test(rel)) throw new Error(`Forbidden .env file in release staging: ${rel}`);
    if (rel.endsWith("hosting.json")) {
      if (!allowHostingPlaceholder) throw new Error(`Forbidden hosting.json in release staging: ${rel}`);
      const content = JSON.parse(readFileSync(file, "utf8")) as { project_id?: string };
      if (content.project_id !== "appgprj_REPLACE_WITH_YOUR_PRIVATE_SITE_ID") {
        throw new Error(`Non-placeholder project_id in ${rel}`);
      }
    }
    if (!/\.(js|mjs|ts|tsx|json|md|txt|css|html|yaml|yml)$/.test(rel)) continue;
    const text = readFileSync(file, "utf8");
    for (const pat of forbiddenPatterns) {
      if (pat.re.test(text)) {
        // Test assertion guard is not allowed in release bundles either (none are packaged).
        throw new Error(`Sanitization gate failed (${pat.name}) in ${rel}`);
      }
    }
    for (const match of text.matchAll(/appgprj_[A-Za-z0-9_-]+/g)) {
      if (match[0] !== "appgprj_REPLACE_WITH_YOUR_PRIVATE_SITE_ID") {
        throw new Error(`Sanitization gate failed (real project_id) in ${rel}`);
      }
    }
  }
}

function latestMigrationName(): string {
  const files = readdirSync(join(ROOT, "services/wardrobe-api/migrations"))
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  return files[files.length - 1] ?? "unknown";
}

function run(cmd: string, cwd = ROOT, envExtra: Record<string, string> = {}) {
  execSync(cmd, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...envExtra },
  });
}

function createZip(sourceDir: string, zipPath: string) {
  execFileSync("zip", ["-qr", zipPath, "."], { cwd: sourceDir, stdio: "inherit" });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = readReleaseConfig();
  verifyVersionConsistency(config, args.tag || undefined);

  if (args.check) {
    console.log(`Release version consistency verified (${config.releaseVersion}, 0 /v7/weather runtime refs).`);
    return;
  }

  const ver = config.releaseVersion;
  const fullCommit = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
  const shortCommit = fullCommit.slice(0, 7);
  const stampEnv = { WARDORA_RELEASE_VERSION: ver, WARDORA_GIT_COMMIT: shortCommit };

  console.log(`Building Wardora release ${ver} (${shortCommit})...`);
  run("npm --workspace @wardrobe/wardrobe-api run build", ROOT, stampEnv);
  run("npm run build:muse && npm run build:dot", join(ROOT, "apps/agent-wardrobe"), stampEnv);
  run("npm run build:dot", join(ROOT, "apps/dot-worker"), stampEnv);

  const outDir = args.outDir;
  const stageRoot = join(outDir, ".stage");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(stageRoot, { recursive: true });

  const fullSchemas = JSON.parse(readFileSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"), "utf8")) as unknown[];
  const uiSchemas = JSON.parse(readFileSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json"), "utf8")) as unknown[];
  const releaseStampJson = JSON.stringify({ ...config, gitCommit: fullCommit, shortCommit, toolCount: fullSchemas.length, uiToolCount: uiSchemas.length }, null, 2) + "\n";

  // 1. Backend runtime tarball
  const backendStage = join(stageRoot, "backend");
  mkdirSync(backendStage, { recursive: true });
  const backendPaths = [
    "packages/domain-catalog/dist",
    "packages/cloud-contracts/dist",
    "services/wardrobe-api/dist",
    "services/wardrobe-api/migrations",
    "deploy/compose.production.yaml",
    "release-version.json",
  ];
  for (const rel of backendPaths) {
    cpSync(join(ROOT, rel), join(backendStage, rel), { recursive: true });
  }
  sanitizeScanDir(backendStage);
  const backendFile = `wardora-backend-runtime-${ver}.tar.gz`;
  execFileSync("tar", ["-czf", join(outDir, backendFile), ...backendPaths], { cwd: backendStage, stdio: "inherit" });

  // 2. Muse bundle zip
  const museStage = join(stageRoot, "muse");
  mkdirSync(join(museStage, "schemas"), { recursive: true });
  mkdirSync(join(museStage, "host-reference"), { recursive: true });
  cpSync(join(ROOT, "apps/agent-wardrobe/dist/muse"), join(museStage, "frontend-dist"), { recursive: true });
  cpSync(join(ROOT, "skills/wardora"), join(museStage, "skills/wardora"), { recursive: true });
  cpSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"), join(museStage, "schemas/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"));
  cpSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json"), join(museStage, "schemas/MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json"));
  cpSync(join(ROOT, "apps/agent-wardrobe/host/wardrobe-host.mjs"), join(museStage, "host-reference/wardrobe-host.mjs"));
  cpSync(join(ROOT, "apps/agent-wardrobe/host/README.md"), join(museStage, "host-reference/README.md"));
  cpSync(join(ROOT, "docs/muse-host-image-paths"), join(museStage, "host-reference/image-paths"), { recursive: true });
  writeFileSync(join(museStage, "release-version.json"), releaseStampJson);
  writeFileSync(
    join(museStage, "MUSE_UPGRADE_GUIDE.md"),
    `# Wardora Muse 原位升级指南（${ver} / ${shortCommit}）\n\n` +
      `- 权威来源：https://github.com/${config.repo}/releases/tag/${ver}\n` +
      `- 必先确认云端 \`getConnectionStatus()\` / \`/api/version\` 的 \`releaseVersion >= ${config.minBackendVersion}\`。\n` +
      `- 保全既有 Space ID、个人独立 Token、投影缓存与 \`outbox\`（全部 \`pending\`/\`conflict\`/\`failed\`）。\n` +
      `- 用 \`frontend-dist/\` 原位替换 Space 前端；用 \`skills/wardora/\` 替代旧 \`muse-wardrobe-intake\`；刷新连接器至 ${fullSchemas.length} 工具。\n` +
      `- 保留全部静态资源（含拼贴计算脚本），先放置新资源再切换入口。保留一份可回退的上一版前端，核对主推、备选、换件、透明图和设置页版本。\n` +
      `- 仅升级 Skill 的账号（即使已有 Space）只需安装 \`skills/wardora/\`（或独立的 \`wardora-skill-${ver}.zip\`）并刷新自己的工具目录，不必覆盖现有 Space 前端或重新授权。\n- 如图片待同步，先核对现有宿主路径、缓存与真实页面；参照 \`host-reference/image-paths/\`，不是实际宿主源码，禁止盲目覆盖。\n`,
  );
  sanitizeScanDir(museStage);
  const museFile = `wardora-muse-bundle-${ver}.zip`;
  createZip(museStage, join(outDir, museFile));

  // 3. Dot bundle zip
  const dotStage = join(stageRoot, "dot");
  mkdirSync(join(dotStage, ".openai"), { recursive: true });
  mkdirSync(join(dotStage, "scripts"), { recursive: true });
  // The released Worker test must run without a source checkout.
  mkdirSync(join(dotStage, "docs"), { recursive: true });
  cpSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"), join(dotStage, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"));
  mkdirSync(join(dotStage, "worker"), { recursive: true });
  mkdirSync(join(dotStage, "tests"), { recursive: true });
  for (const f of ["package.json", ".env.example", "README.md"]) {
    cpSync(join(ROOT, "apps/dot-worker", f), join(dotStage, f));
  }
  cpSync(join(ROOT, "apps/dot-worker/.openai/hosting.example.json"), join(dotStage, ".openai/hosting.example.json"));
  cpSync(join(ROOT, "apps/dot-worker/scripts/build-worker.mjs"), join(dotStage, "scripts/build-worker.mjs"));
  cpSync(join(ROOT, "apps/dot-worker/worker/index.js"), join(dotStage, "worker/index.js"));
  cpSync(join(ROOT, "apps/dot-worker/tests/worker.test.mjs"), join(dotStage, "tests/worker.test.mjs"));
  cpSync(join(ROOT, "apps/dot-worker/dist"), join(dotStage, "dist"), { recursive: true });
  writeFileSync(join(dotStage, "release-version.json"), releaseStampJson);
  writeFileSync(
    join(dotStage, "DOT_UPGRADE_GUIDE.md"),
    `# Wardora Dot Site 原位热更新指南（${ver} / ${shortCommit}）\n\n` +
      `- 权威来源：https://github.com/${config.repo}/releases/tag/${ver}\n` +
      `- 必先确认云端 \`/api/version\` 的 \`releaseVersion >= ${config.minBackendVersion}\`。\n` +
      `- 保留既有私有 Site ID、真实 \`.openai/hosting.json\`、域名、插件绑定与全部 Secrets；严禁覆盖真实 \`hosting.json\`。\n` +
      `- 在独立解压根目录运行 \`node --test tests/worker.test.mjs\`，直接验证预构建包。重新构建脚本只在完整源码仓库使用。\n` +
      `- 备份旧版本后成套替换 \`dist/client/\`（含全部 assets）及 \`dist/server/\`。同步 \`worker/index.js\` 源模板，运行入口为预构建的 \`dist/server/index.js\`。仅按需同步测试和包元数据。禁止整包覆盖现有项目或复制配置占位文件。\n` +
      `- 核对 \`/api/worker-version\`、设置页、${fullSchemas.length} 项工具、图片与换件。异常时一起恢复上版 client 和 server。\n`,
  );
  sanitizeScanDir(dotStage, true);
  const dotFile = `wardora-dot-bundle-${ver}.zip`;
  createZip(dotStage, join(outDir, dotFile));

  // 4. Skill-only zip
  const skillStage = join(stageRoot, "skill");
  mkdirSync(skillStage, { recursive: true });
  cpSync(join(ROOT, "skills/wardora"), join(skillStage, "skills/wardora"), { recursive: true });
  writeFileSync(join(skillStage, "release-version.json"), releaseStampJson);
  sanitizeScanDir(skillStage);
  const skillFile = `wardora-skill-${ver}.zip`;
  createZip(skillStage, join(outDir, skillFile));

  // 5. Full tool schemas JSON
  const schemasFile = `wardora-schemas-${ver}.json`;
  cpSync(join(ROOT, "docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json"), join(outDir, schemasFile));

  const assetInfo = (filename: string) => {
    const p = join(outDir, filename);
    return { filename, bytes: statSync(p).size, sha256: sha256File(p) };
  };

  const manifest = {
    releaseVersion: ver,
    gitCommit: fullCommit,
    shortCommit,
    publishedAt: new Date().toISOString(),
    repo: config.repo,
    toolCount: fullSchemas.length,
    uiToolCount: uiSchemas.length,
    minBackendVersion: config.minBackendVersion,
    minClientVersion: config.minClientVersion,
    skillVersion: config.skillVersion,
    requiresDbMigration: false,
    latestMigration: latestMigrationName(),
    composeSha256: sha256File(join(ROOT, "deploy/compose.production.yaml")),
    assets: {
      backendRuntime: assetInfo(backendFile),
      museBundle: assetInfo(museFile),
      dotBundle: assetInfo(dotFile),
      skillBundle: assetInfo(skillFile),
      schemas: assetInfo(schemasFile),
    },
  };
  writeFileSync(join(outDir, "release-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const checksumFiles = [backendFile, museFile, dotFile, skillFile, schemasFile, "release-manifest.json"];
  const sums = checksumFiles.map((f) => `${sha256File(join(outDir, f))}  ${f}`).join("\n") + "\n";
  writeFileSync(join(outDir, "SHA256SUMS.txt"), sums);

  writeFileSync(
    join(outDir, "RELEASE_NOTES.md"),
    `# Wardora ${ver}\n\n` +
      `- **Commit**: \`${fullCommit}\`\n` +
      `- **MCP Tools**: \`${fullSchemas.length}\` (UI: \`${uiSchemas.length}\`)\n` +
      `- **Min Backend Version**: \`${config.minBackendVersion}\`\n` +
      `- **DB Migration Required**: \`false\` (latest: \`${manifest.latestMigration}\`)\n\n` +
      (ver === "v2.5.0" ?
        `## 本次更新\n\n` +
        `- 今日与明日穿搭、套装、计划和种草预览共用拼贴布局。增减衣层时，衣裤、鞋包和配饰按同一倍率变化，再按可见轮廓衔接。\n` +
        `- 改进长件、裙裤、小包和背包的叠放，按可见区域选择单品。图片迟到、不可用或无权限时保留明确状态。\n` +
        `- 已满足最低后端版本时可单独更新前端。无需迁移或更换授权。先校验清单与 SHA-256，再按包内指南原位更新。保留全部 assets、现有宿主和本地配置。\n\n` : "") +
      `## Release Assets\n` +
      `| Asset | Consumer |\n| --- | --- |\n` +
      `| \`release-manifest.json\` | 全部端唯一版本清单索引 |\n` +
      `| \`SHA256SUMS.txt\` | 全量校验和 |\n` +
      `| \`${backendFile}\` | 云端 \`wardrobe-cloud\`（配合 \`deploy/deploy-from-release.py ${ver}\`） |\n` +
      `| \`${museFile}\` | Muse Space（前端 + \`skills/wardora/\` + Schemas） |\n` +
      `| \`${dotFile}\` | Dot Site（脱敏 Worker + 前端） |\n` +
      `| \`${skillFile}\` | 纯对话 Agent / 独立账号 Skill 对齐 |\n` +
      `| \`${schemasFile}\` | 完整 ${fullSchemas.length} 工具 MCP Schema |\n\n` +
      `> 完整安装与一键升级协议见 [docs/RELEASE_INSTALL.md](https://github.com/${config.repo}/blob/${ver}/docs/RELEASE_INSTALL.md)。\n`,
  );

  rmSync(stageRoot, { recursive: true, force: true });
  const verifyEntries = existsSync(join(outDir, "SHA256SUMS.txt"))
    ? readdirSync(outDir).sort()
    : [];
  console.log(`Built ${verifyEntries.length} files in ${outDir}:\n- ${verifyEntries.join("\n- ")}`);
}

main();
