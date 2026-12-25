import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import assert from 'node:assert/strict';

async function readManifest() {
  const privatePath = '.openai/hosting.json';
  const examplePath = '.openai/hosting.example.json';
  let chosen = examplePath;
  try {
    await access(privatePath);
    chosen = privatePath;
  } catch {
    chosen = examplePath;
  }
  const manifest = JSON.parse(await readFile(chosen, 'utf8'));
  assert.equal(typeof manifest?.project_id, 'string', 'hosting manifest requires project_id string');
  assert.ok(manifest.project_id.trim().length > 0, 'hosting manifest project_id must be non-empty');
  assert.equal(manifest.d1, null, 'hosting manifest must keep d1 null');
  assert.equal(manifest.r2, null, 'hosting manifest must keep r2 null');
  assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.includes('mcp'), 'hosting manifest capabilities must include mcp');
  return { manifest, chosen };
}

const { manifest, chosen } = await readManifest();
const tools = JSON.parse(await readFile('../../docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json', 'utf8'));
assert.ok(Array.isArray(tools) && tools.length > 0, 'exported MCP tool catalog must be non-empty');
assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, 'exported MCP tool names must be unique');

const releaseMeta = JSON.parse(await readFile('../../release-version.json', 'utf8'));
let gitShortSha = 'dev';
try {
  gitShortSha = execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev';
} catch {
  gitShortSha = 'dev';
}
const releaseStamp = {
  releaseVersion: process.env.WARDORA_RELEASE_VERSION || releaseMeta.releaseVersion,
  gitCommit: process.env.WARDORA_GIT_COMMIT || gitShortSha,
  toolCount: tools.length,
};

const code = await readFile('worker/index.js', 'utf8');
assert.ok(code.includes('/*__TOOL_CATALOG__*/ []'), 'worker template placeholder missing');
assert.ok(code.includes('/*__RELEASE_META__*/ {}'), 'worker release meta placeholder missing');

await rm('dist', { recursive: true, force: true });
await mkdir('dist/server', { recursive: true });
await mkdir('dist/.openai', { recursive: true });
await cp('../agent-wardrobe/dist/dot', 'dist/client', { recursive: true });
await writeFile(
  'dist/server/index.js',
  code
    .replace('/*__TOOL_CATALOG__*/ []', JSON.stringify(tools))
    .replace('/*__RELEASE_META__*/ {}', JSON.stringify(releaseStamp)),
);
await writeFile('dist/.openai/hosting.json', JSON.stringify(manifest, null, 2) + '\n');
await writeFile(
  'dist/server/wrangler.json',
  JSON.stringify({
    main: 'index.js',
    compatibility_date: '2026-12-01',
    assets: { directory: '../client', binding: 'ASSETS', run_worker_first: true },
  }) + '\n',
);

const js = await import(new URL('../dist/server/index.js', import.meta.url));
assert.equal(typeof js.default.fetch, 'function');
const html = await readFile('dist/client/index.html', 'utf8');
assert.ok(html.includes('衣橱穿搭助手'));
console.log(`Built Dot Worker ESM (${tools.length} tools, manifest=${chosen}) consuming ../agent-wardrobe/dist/dot`);
