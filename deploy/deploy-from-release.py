#!/usr/bin/env python3
"""
Deploy Wardora backend from an official GitHub Release tag (or 'latest'),
or from a locally downloaded release directory via '--from-dir <local_dir>'.
Verifies SHA256 checksums, backs up PostgreSQL with isolated restore test, runs
a capped 3-request live QWeather Weather v1 probe BEFORE cutover, updates
wardrobe-api + recommendation-worker with zero restarts of postgres/travel/ledger/caddy,
validates dual-owner read-only checks + 11 integrity checks, and rolls back automatically
on any failure.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO = "Akira362680164/wardrobe-outfit-pwa"
ROOT = "/opt/wardrobe-cloud"
API = "wardrobe-cloud-wardrobe-api-1"
WORKER = "wardrobe-cloud-recommendation-worker-1"
PG = "wardrobe-cloud-postgres-1"
ENV = ROOT + "/.env"
COMPOSE = ROOT + "/compose.production.yaml"
SOURCE = ROOT + "/source"
RELEASES = ROOT + "/releases"
BACKUPS = ROOT + "/backups"
compose = ["docker", "compose", "-p", "wardrobe-cloud", "--project-directory", ROOT, "--env-file", ENV, "-f", COMPOSE]


def run(args, timeout=120):
    return subprocess.run(args, capture_output=True, timeout=timeout)


def check(args, timeout=120):
    r = run(args, timeout)
    if r.returncode:
        raise RuntimeError(f"command_failed_{r.returncode}: {args[0]} {r.stderr.decode(errors='replace')[:400]}")
    return r.stdout


def inspect(name):
    return json.loads(check(["docker", "inspect", name]))[0]


def pg(sql):
    return check(["docker", "exec", PG, "sh", "-c", 'psql -U "$POSTGRES_USER" -d wardrobe -Atq -v ON_ERROR_STOP=1 -c "$1"', "sh", sql]).decode().strip()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "wardora-release-deployer"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download(url, dest):
    req = urllib.request.Request(url, headers={"User-Agent": "wardora-release-deployer"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as f:
        shutil.copyfileobj(resp, f)


def atomic(path, data, old_stat):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".wardora-rel-")
    try:
        os.fchmod(fd, stat.S_IMODE(old_stat.st_mode))
        os.fchown(fd, old_stat.st_uid, old_stat.st_gid)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def node(script):
    return check(["docker", "exec", API, "node", "--input-type=module", "-e", script], timeout=120)


def snapshot():
    tables = [
        "users", "personal_agent_grants", "garments", "assets", "asset_bindings",
        "outfits", "outfit_items", "wishlist_items", "wear_events", "outfit_plans",
        "trip_plans", "profiles", "user_location_profiles", "location_date_overrides",
        "weather_exact_date_overrides", "sync_changes",
    ]
    counts = dict(zip(tables, map(int, pg("select " + ",".join(f"(select count(*) from {t})" for t in tables) + ";").split("|"))))
    owners = pg(
        "select u.agent_owner_key||'|'||count(g.id)||'|'||coalesce((select max(change_seq) from sync_changes s where s.user_id=u.id),0) "
        "from users u left join garments g on g.user_id=u.id and g.deleted_at is null "
        "where u.agent_owner_key is not null group by u.id,u.agent_owner_key order by u.agent_owner_key;"
    ).splitlines()
    return {
        "counts": counts,
        "owners": owners,
        "migrationCount": int(pg("select count(*) from drizzle.__drizzle_migrations;")),
        "migrationDigest": pg("select md5(coalesce(string_agg(id::text||':'||hash||':'||created_at::text,'|' order by id),'')) from drizzle.__drizzle_migrations;"),
        "grantSnapshot": pg("select md5(coalesce(string_agg(u.id::text||g.id::text||g.token_hash||array_to_string(g.scopes,','),'|' order by u.id,g.id),'')) from users u join personal_agent_grants g on g.user_id=u.id where g.revoked_at is null and u.disabled_at is null;"),
        "legacyWeatherSnapshot": pg("select md5(coalesce((select string_agg(to_jsonb(x)::text,'|' order by id) from user_location_profiles x),'')||coalesce((select string_agg(to_jsonb(y)::text,'|' order by id) from location_date_overrides y),''));"),
        "exactWeatherSnapshot": pg("select md5(coalesce((select string_agg(to_jsonb(x)::text,'|' order by id) from weather_exact_date_overrides x),''));"),
        "identitySnapshot": pg("select " + ",".join(f"(select md5(coalesce(string_agg(id::text||':'||revision::text,'|' order by id),'')) from {t})" for t in ["garments", "outfits", "wishlist_items", "outfit_plans", "trip_plans"]) + ";"),
        "mediaSnapshot": pg("select (select md5(coalesce(string_agg(id::text||':'||user_id::text||':'||revision::text||':'||coalesce(sha256,'')||':'||coalesce(original_storage_key,'')||':'||coalesce(thumbnail_storage_key,'')||':'||coalesce(payload->'uploads','{}'::jsonb)::text,'|' order by id),'')) from assets),(select md5(coalesce(string_agg(user_id::text||':'||owner_entity_type::text||':'||owner_entity_id::text||':'||field_name||':'||asset_id::text,'|' order by user_id,owner_entity_type,owner_entity_id,field_name),'')) from asset_bindings);"),
        "storageFileCount": int(check(["sh", "-c", "find /srv/wardrobe/storage -type f | wc -l"]).decode().strip()),
        "outside": {n: {"id": inspect(n)["Id"], "running": inspect(n)["State"]["Running"]} for n in [PG, "travel-service", "muse-ledger-relay"]},
        "caddy": [check(["systemctl", "is-active", "caddy"]).decode().strip(), check(["systemctl", "show", "caddy", "-p", "ActiveEnterTimestampMonotonic", "--value"]).decode().strip()],
    }


def backup_and_verify(bk_dir, ts):
    os.makedirs(bk_dir, mode=0o700, exist_ok=True)
    shutil.copy2(ENV, os.path.join(bk_dir, ".env.bak"))
    os.chmod(os.path.join(bk_dir, ".env.bak"), 0o600)
    shutil.copy2(COMPOSE, os.path.join(bk_dir, "compose.production.yaml.bak"))
    dump_path = os.path.join(bk_dir, "wardrobe.dump")
    with open(dump_path, "wb") as f:
        r = subprocess.run(["docker", "exec", PG, "sh", "-c", 'pg_dump -U "$POSTGRES_USER" -d wardrobe -Fc'], stdout=f, stderr=subprocess.PIPE, timeout=180)
        if r.returncode:
            raise RuntimeError(f"pg_dump_failed: {r.stderr.decode(errors='replace')[:300]}")
    os.chmod(dump_path, 0o600)
    verify_db = f"wardrobe_restore_verify_{ts.lower()}"
    try:
        check(["docker", "exec", PG, "sh", "-c", f'dropdb -U "$POSTGRES_USER" --if-exists {verify_db}'])
        check(["docker", "exec", PG, "sh", "-c", f'createdb -U "$POSTGRES_USER" {verify_db}'])
        with open(dump_path, "rb") as f:
            r = subprocess.run(["docker", "exec", "-i", PG, "sh", "-c", f'pg_restore -U "$POSTGRES_USER" -d {verify_db} --no-owner --exit-on-error'], stdin=f, stderr=subprocess.PIPE, timeout=180)
            if r.returncode:
                raise RuntimeError(f"pg_restore_failed: {r.stderr.decode(errors='replace')[:300]}")
        tables = "users personal_agent_grants garments outfits wishlist_items outfit_plans trip_plans assets asset_bindings weather_exact_date_overrides drizzle.__drizzle_migrations".split()
        sql = "select " + ",".join(f"(select count(*) from {t})" for t in tables) + ";"
        live = pg(sql)
        rest = check(["docker", "exec", PG, "sh", "-c", f'psql -U "$POSTGRES_USER" -d {verify_db} -Atq -v ON_ERROR_STOP=1 -c "$1"', "sh", sql]).decode().strip()
        if live != rest:
            raise RuntimeError(f"restore_count_mismatch: live={live} rest={rest}")
    finally:
        run(["docker", "exec", PG, "sh", "-c", f'dropdb -U "$POSTGRES_USER" --if-exists {verify_db}'])


def wait_ready(commit, version, seconds=150):
    end = time.time() + seconds
    while time.time() < end:
        try:
            r = json.loads(node("const [r,v]=await Promise.all([fetch('http://127.0.0.1:3000/api/ready',{signal:AbortSignal.timeout(5000)}),fetch('http://127.0.0.1:3000/api/version',{signal:AbortSignal.timeout(5000)})]);const j=await v.json();console.log(JSON.stringify({ready:r.status,commit:j.gitCommit,releaseVersion:j.releaseVersion}));"))
            if r.get("ready") == 200 and r.get("commit") == commit and r.get("releaseVersion") == version:
                return True
        except Exception:
            pass
        time.sleep(2)
    return False


def live_weather_v1_probe(image):
    script = r"""
    import { QWeatherProvider, qweatherOptionsFromEnv } from "./dist/weather/qweather-provider.js";
    const opts = qweatherOptionsFromEnv();
    let count = 0;
    const transport = [];
    const fetchImpl = async (input, init) => {
      if (count >= 3) throw new Error("probe_cap_exceeded");
      count += 1;
      const u = new URL(input instanceof Request ? input.url : input.toString());
      if (u.pathname.startsWith("/v7/weather")) throw new Error("forbidden_v7_weather_path");
      if (u.searchParams.has("unit")) throw new Error("forbidden_legacy_unit_param");
      const t0 = performance.now();
      const res = await fetch(input, init);
      transport.push({ endpoint: u.pathname.replace(/\/[-0-9.]+\/[-0-9.]+$/, "/{lat}/{lon}"), status: res.status, latencyMs: Math.round((performance.now() - t0) * 10) / 10 });
      return res;
    };
    const shanghai = { locationId: "101020100", displayName: "上海", timezone: "Asia/Shanghai", centroidLatitude: 31.23, centroidLongitude: 121.47 };
    const provider = new QWeatherProvider({ ...opts, fetchImpl });
    const [cur, day, hr] = await Promise.all([
      provider.getCurrent(shanghai, "zh"),
      provider.getDailyV1(shanghai, "zh"),
      provider.getHourlyDetailed(shanghai, "zh", "m"),
    ]);
    const ok = transport.length === 3 && transport.every(t => t.status === 200) && cur.data.sourceVersion === "v1" && day.data.length === 7 && hr.data.length >= 72;
    console.log(JSON.stringify({ ok, count, transport }));
    if (!ok) process.exit(2);
    """
    return json.loads(check([
        "docker", "run", "--rm",
        "--env-file", ENV,
        "-e", "QWEATHER_PRIVATE_KEY_FILE=/run/secrets/qweather/ed25519-private.pem",
        "-v", f"{ROOT}/secrets/qweather/ed25519-private.pem:/run/secrets/qweather/ed25519-private.pem:ro",
        image, "node", "--input-type=module", "-e", script,
    ], timeout=60))


def parse_args():
    parser = argparse.ArgumentParser(description="Deploy Wardora backend from an official GitHub Release.")
    parser.add_argument("target", help="Release tag (e.g. v2.2.0) or 'latest' (direct download mode only).")
    parser.add_argument("--from-dir", dest="from_dir", help="Local directory containing release-manifest.json, SHA256SUMS.txt, backend runtime tarball, and source-<tag>.tar.gz.")
    args = parser.parse_args()
    target = args.target.strip()
    if not target:
        parser.error("target must not be empty")
    if args.from_dir and target == "latest":
        parser.error("--from-dir requires an explicit release tag (e.g. v2.2.0), not 'latest'")
    return target, args.from_dir


def copy_local(src, dest):
    if not os.path.isfile(src):
        raise RuntimeError(f"missing_local_asset: {src}")
    shutil.copyfile(src, dest)


def main():
    target, from_dir = parse_args()
    if from_dir:
        from_dir = os.path.abspath(from_dir)
        if not os.path.isdir(from_dir):
            raise RuntimeError(f"from_dir_not_found: {from_dir}")
        tag = target
        asset_map = None
    else:
        release_url = f"https://api.github.com/repos/{REPO}/releases/latest" if target == "latest" else f"https://api.github.com/repos/{REPO}/releases/tags/{target}"
        rel = fetch_json(release_url)
        tag = rel["tag_name"]
        asset_map = {a["name"]: a["browser_download_url"] for a in rel.get("assets", [])}
        for req_name in ["release-manifest.json", "SHA256SUMS.txt"]:
            if req_name not in asset_map:
                raise RuntimeError(f"missing_release_asset: {req_name}")

    ts = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    stg = tempfile.mkdtemp(prefix=f"wardora-rel-{tag}-")
    changed = False
    compose_changed = False
    worker_touched = False
    done = False
    original_env = None
    env_stat = None
    original_compose = None
    compose_stat = None
    old_release = os.readlink(SOURCE)
    old_image = inspect(API)["Config"]["Image"]
    bk_dir = os.path.join(BACKUPS, f"pre-{tag}-{ts}")

    try:
        manifest_path = os.path.join(stg, "release-manifest.json")
        sums_path = os.path.join(stg, "SHA256SUMS.txt")
        if from_dir:
            copy_local(os.path.join(from_dir, "release-manifest.json"), manifest_path)
            copy_local(os.path.join(from_dir, "SHA256SUMS.txt"), sums_path)
        else:
            download(asset_map["release-manifest.json"], manifest_path)
            download(asset_map["SHA256SUMS.txt"], sums_path)
        sums = {}
        with open(sums_path, "r", encoding="utf-8") as f:
            for line in f:
                parts = line.strip().split()
                if len(parts) == 2:
                    sums[parts[1]] = parts[0]

        if sha256_file(manifest_path) != sums.get("release-manifest.json"):
            raise RuntimeError("manifest_sha256_mismatch")
        manifest = json.load(open(manifest_path, "r", encoding="utf-8"))
        if manifest["releaseVersion"] != tag:
            raise RuntimeError("manifest_tag_mismatch")

        backend_meta = manifest["assets"]["backendRuntime"]
        backend_name = backend_meta["filename"]
        backend_path = os.path.join(stg, backend_name)
        if from_dir:
            copy_local(os.path.join(from_dir, backend_name), backend_path)
        else:
            if backend_name not in asset_map:
                raise RuntimeError(f"missing_release_asset: {backend_name}")
            download(asset_map[backend_name], backend_path)
        actual_sha = sha256_file(backend_path)
        if actual_sha != backend_meta["sha256"] or actual_sha != sums.get(backend_name):
            raise RuntimeError("backend_runtime_sha256_mismatch")

        src_tar = os.path.join(stg, "source.tar.gz")
        if from_dir:
            copy_local(os.path.join(from_dir, f"source-{tag}.tar.gz"), src_tar)

        print(json.dumps({"verifiedRelease": tag, "commit": manifest["gitCommit"], "toolCount": manifest["toolCount"], "source": "local_dir" if from_dir else "github_release"}), flush=True)

        backup_and_verify(bk_dir, ts)
        baseline = snapshot()
        with open(os.path.join(bk_dir, "baseline.json"), "w", encoding="utf-8") as f:
            json.dump(baseline, f, indent=2)
        os.chmod(os.path.join(bk_dir, "baseline.json"), 0o600)
        print(json.dumps({"backupVerified": True, "backupDir": bk_dir}), flush=True)

        build_dir = os.path.join(stg, "build")
        os.makedirs(build_dir, exist_ok=True)
        check(["tar", "-xzf", backend_path, "-C", build_dir])
        new_compose_path = os.path.join(build_dir, "deploy", "compose.production.yaml")
        if sha256_file(new_compose_path) != manifest["composeSha256"]:
            raise RuntimeError("compose_sha256_mismatch")

        rel_dir = os.path.join(RELEASES, tag)
        if os.path.exists(rel_dir):
            shutil.rmtree(rel_dir)
        os.makedirs(rel_dir, exist_ok=True)
        if not from_dir:
            download(f"https://github.com/{REPO}/archive/refs/tags/{tag}.tar.gz", src_tar)
        check(["tar", "-xzf", src_tar, "--strip-components=1", "-C", rel_dir])

        new_image = f"wardrobe-api:{tag}-runtime"
        with open(os.path.join(build_dir, "Dockerfile"), "w", encoding="utf-8") as f:
            f.write(
                f"FROM {old_image}\n"
                "COPY packages/domain-catalog/dist /app/packages/domain-catalog/dist\n"
                "COPY packages/cloud-contracts/dist /app/packages/cloud-contracts/dist\n"
                "COPY services/wardrobe-api/dist /app/services/wardrobe-api/dist\n"
                "COPY services/wardrobe-api/migrations /app/services/wardrobe-api/migrations\n"
            )
        check(["docker", "build", "-t", new_image, build_dir], timeout=180)
        probe = live_weather_v1_probe(new_image)
        print(json.dumps({"weatherV1Probe": probe}), flush=True)

        original_compose = open(COMPOSE, "rb").read()
        compose_stat = os.stat(COMPOSE)
        new_compose_bytes = open(new_compose_path, "rb").read()
        if new_compose_bytes != original_compose:
            atomic(COMPOSE, new_compose_bytes, compose_stat)
            compose_changed = True

        original_env = open(ENV, "rb").read()
        env_stat = os.stat(ENV)
        new_env = re.sub(br"(?m)^WARDROBE_API_IMAGE=.*$", b"WARDROBE_API_IMAGE=" + new_image.encode(), original_env)
        new_env = re.sub(br"(?m)^GIT_COMMIT=.*$", b"GIT_COMMIT=" + manifest["gitCommit"].encode(), new_env)
        if re.search(br"(?m)^RELEASE_VERSION=", new_env):
            new_env = re.sub(br"(?m)^RELEASE_VERSION=.*$", b"RELEASE_VERSION=" + tag.encode(), new_env)
        else:
            new_env = new_env.rstrip(b"\n") + b"\nRELEASE_VERSION=" + tag.encode() + b"\n"
        atomic(ENV, new_env, env_stat)
        changed = True

        check(compose + ["config", "--quiet"])
        check(compose + ["up", "-d", "--no-deps", "wardrobe-api"], timeout=150)
        if not wait_ready(manifest["gitCommit"], tag):
            raise RuntimeError("new_api_ready_failed")

        pub = json.loads(node(
            "const base='https://api.zhengfangapps.cloud';"
            "const [h,r,v,m,a,lg]=await Promise.all(["
            "fetch(base+'/api/health',{signal:AbortSignal.timeout(8000)}),"
            "fetch(base+'/api/ready',{signal:AbortSignal.timeout(8000)}),"
            "fetch(base+'/api/version',{signal:AbortSignal.timeout(8000)}),"
            "fetch(base+'/wardrobe/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}),"
            "fetch(base+'/api/agent/ui/actions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'getToday',args:{}})}),"
            "fetch(base+'/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})"
            "]);"
            "const vj=await v.json();"
            "console.log(JSON.stringify({health:h.status,ready:r.status,releaseVersion:vj.releaseVersion,gitCommit:vj.gitCommit,toolCount:vj.toolCount,mcpUnauth:m.status,uiUnauth:a.status,legacy:lg.status}));"
        ))
        print(json.dumps({"publicChecks": pub}), flush=True)
        if pub["health"] != 200 or pub["ready"] != 200 or pub["releaseVersion"] != tag or pub["gitCommit"] != manifest["gitCommit"] or pub["toolCount"] != manifest["toolCount"] or pub["mcpUnauth"] != 401 or pub["uiUnauth"] != 401 or pub["legacy"] != 404:
            raise RuntimeError(f"public_check_failed: {pub}")

        owner_script = r"""
        import Fastify from 'fastify';
        import {getPostgresPool,closeDatabase} from './dist/db/client.js';
        import {PersonalAgentGrantService} from './dist/agent/grants.js';
        import {registerPersonalAgentRoutes} from './dist/agent/routes.js';
        import {WorkspaceQueryService} from './dist/workspace/query-service.js';
        import {WorkspaceCommandService} from './dist/workspace/command-service.js';
        import {AssetService} from './dist/assets/service.js';
        import {UnavailableStorageProvider} from './dist/storage/provider.js';
        const pool=getPostgresPool(),grants=new PersonalAgentGrantService(undefined,{approvedOwnersOnly:true});
        const rows=(await pool.query("select g.id,g.user_id,g.client,g.label,g.scopes from users u join personal_agent_grants g on g.user_id=u.id where u.agent_owner_key=any($1::text[]) and g.revoked_at is null and u.disabled_at is null order by u.agent_owner_key",[['fangzheng','cynthia']])).rows;
        const tokenMap=new Map();
        const proxyGrants=Object.create(grants);
        proxyGrants.authenticate=async(auth)=>tokenMap.get(auth??'')??null;
        const app=Fastify({logger:false});
        registerPersonalAgentRoutes(app,proxyGrants,null,new WorkspaceQueryService(),new WorkspaceCommandService(),new AssetService(new UnavailableStorageProvider()),{manageBySession:false});
        await app.ready();
        const checks=[];
        try {
          for (let i=0;i<rows.length;i++) {
            const r=rows[i];
            const auth='Bearer check-'+i;
            tokenMap.set(auth,{id:r.id,userId:r.user_id,client:r.client,label:r.label,scopes:r.scopes});
            const callMcp=async(name,args={})=>{
              const res=await app.inject({method:'POST',url:'/wardrobe/mcp',headers:{authorization:auth,'x-wardrobe-ui-mode':'muse'},payload:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}});
              const body=res.json();
              return {status:res.statusCode,isError:body?.result?.isError!==false,data:body?.result?.structuredContent?.data};
            };
            const c=await callMcp('getConnectionStatus',{});
            const t=await callMcp('getToday',{});
            const ovArgs={startDate:'2026-12-01',endDate:'2027-01-31',limit:50,includeCleared:false};
            const ov=await callMcp('listWeatherOverrides',ovArgs);
            const ovHttpRes=await app.inject({method:'POST',url:'/api/agent/ui/actions',headers:{authorization:auth,'x-wardrobe-ui-mode':'dot'},payload:{action:'listWeatherOverrides',args:ovArgs}});
            const ovHttp=ovHttpRes.json();
            const wp=await callMcp('getWardrobeProfile',{});
            const wpHttpRes=await app.inject({method:'POST',url:'/api/agent/ui/actions',headers:{authorization:auth,'x-wardrobe-ui-mode':'dot'},payload:{action:'getWardrobeProfile',args:{}}});
            const wpHttp=wpHttpRes.json();
            const lg=await callMcp('listGarments',{limit:1});
            const expected=Number((await pool.query('select count(*) from garments where user_id=$1 and deleted_at is null',[r.user_id])).rows[0].count);
            checks.push({
              connected: c.status===200 && !c.isError && c.data?.connected===true,
              releaseVersion: c.data?.releaseVersion,
              toolCount: c.data?.toolCount,
              fullToolCount: c.data?.fullToolCount,
              no1970: t.status===200 && !t.isError && !JSON.stringify(t.data).includes('1970-01-01'),
              timestampSource: t.data?.weatherStatus?.timestampSource,
              ovOk: ov.status===200 && !ov.isError && Array.isArray(ov.data?.items),
              ovHttpOk: ovHttpRes.statusCode===200 && Array.isArray(ovHttp?.data?.items) && Array.isArray(ov.data?.items) && ovHttp.data.items.length===ov.data.items.length,
              ovCount: Array.isArray(ov.data?.items)?ov.data.items.length:-1,
              wpOk: wp.status===200 && !wp.isError && typeof wp.data?.exists==='boolean',
              wpHttpOk: wpHttpRes.statusCode===200 && typeof wpHttp?.data?.exists==='boolean' && wpHttp.data.exists===wp.data.exists,
              ownerRead: lg.status===200 && !lg.isError && lg.data?.total===expected,
            });
          }
        } finally {
          await app.close();
          await closeDatabase();
        }
        console.log(JSON.stringify({ownerCount: rows.length, checks}));
        """
        owner_res = json.loads(node(owner_script))
        print(json.dumps({"ownerChecks": owner_res}), flush=True)
        if owner_res["ownerCount"] != 2 or not all(c["connected"] and c["releaseVersion"] == tag and c["fullToolCount"] == manifest["toolCount"] and c["no1970"] and c["ovOk"] and c["ovHttpOk"] and c["wpOk"] and c["wpHttpOk"] and c["ownerRead"] for c in owner_res["checks"]):
            raise RuntimeError(f"owner_check_failed: {owner_res}")

        worker_touched = True
        check(compose + ["up", "-d", "--no-deps", "recommendation-worker"], timeout=150)
        if inspect(WORKER)["Config"]["Image"] != new_image or not inspect(WORKER)["State"]["Running"]:
            raise RuntimeError("worker_check_failed")

        tmp_link = SOURCE + f".new-{tag}"
        if os.path.lexists(tmp_link):
            os.unlink(tmp_link)
        os.symlink(rel_dir, tmp_link)
        os.replace(tmp_link, SOURCE)

        after = snapshot()
        integrity = {
            "migrationUnchanged": after["migrationCount"] == baseline["migrationCount"] and after["migrationDigest"] == baseline["migrationDigest"],
            "grantsUnchanged": after["grantSnapshot"] == baseline["grantSnapshot"],
            "legacyWeatherUnchanged": after["legacyWeatherSnapshot"] == baseline["legacyWeatherSnapshot"],
            "exactWeatherUnchanged": after["exactWeatherSnapshot"] == baseline["exactWeatherSnapshot"],
            "countsUnchanged": after["counts"] == baseline["counts"],
            "ownersUnchanged": after["owners"] == baseline["owners"],
            "identityUnchanged": after["identitySnapshot"] == baseline["identitySnapshot"],
            "mediaUnchanged": after["mediaSnapshot"] == baseline["mediaSnapshot"],
            "storageCountUnchanged": after["storageFileCount"] == baseline["storageFileCount"],
            "outsideUnchanged": after["outside"] == baseline["outside"],
            "caddyUnchanged": after["caddy"] == baseline["caddy"],
            "sourceSymlink": os.readlink(SOURCE),
        }
        print(json.dumps({"integrity": integrity}), flush=True)
        if not all(v is True for k, v in integrity.items() if k != "sourceSymlink"):
            raise RuntimeError(f"integrity_mismatch: {integrity}")
        done = True
        print(json.dumps({"deploySucceeded": True, "releaseVersion": tag, "image": new_image, "commit": manifest["gitCommit"]}), flush=True)
    finally:
        if not done and changed and original_env is not None and env_stat is not None:
            print(json.dumps({"rollingBack": True, "toImage": old_image}), flush=True)
            atomic(ENV, original_env, env_stat)
            if compose_changed and original_compose is not None and compose_stat is not None:
                atomic(COMPOSE, original_compose, compose_stat)
            run(compose + ["up", "-d", "--no-deps", "wardrobe-api"], timeout=150)
            if worker_touched:
                run(compose + ["up", "-d", "--no-deps", "recommendation-worker"], timeout=150)
            tmp_link = SOURCE + ".rollback"
            if os.path.lexists(tmp_link):
                os.unlink(tmp_link)
            os.symlink(old_release, tmp_link)
            os.replace(tmp_link, SOURCE)
        shutil.rmtree(stg, ignore_errors=True)


if __name__ == "__main__":
    main()
