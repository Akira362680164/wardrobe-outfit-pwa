import { closeDatabase } from "../db/client.js";
import { AgentOwnerAdmin, OwnerAdminError } from "../agent/owner-admin.js";
import { resolveAuthMode } from "../auth/mode.js";

const USAGE = [
  "approve OWNER_KEY wardrobe:read[,wardrobe:write][,images:read]",
  "list [OWNER_KEY]",
  "revoke OWNER_KEY GRANT_ID",
  "rotate OWNER_KEY GRANT_ID",
].join("\n");

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--help") { console.log(USAGE); return; }
  if (resolveAuthMode() !== "token-only") throw new OwnerAdminError("invalid_request");
  const [command, ...params] = args;
  const admin = new AgentOwnerAdmin();
  let result: unknown;
  switch (command) {
    case "approve": {
      if (params.length !== 2) throw new OwnerAdminError("invalid_request");
      const [ownerKey, scopes] = params;
      result = await admin.approve({ ownerKey: ownerKey!, scopes: scopes!.split(",") as never });
      break;
    }
    case "list":
      if (params.length > 1) throw new OwnerAdminError("invalid_request");
      result = await admin.list(params[0]);
      break;
    case "revoke":
    case "rotate":
      if (params.length !== 2) throw new OwnerAdminError("invalid_request");
      result = command === "revoke" ? await admin.revoke(params[0]!, params[1]!) : await admin.rotate(params[0]!, params[1]!);
      break;
    default: throw new OwnerAdminError("invalid_request");
  }
  // stdout is the sole one-time token delivery channel for approved issue/rotate.
  // Never log, persist plaintext, or send the output through an HTTP endpoint.
  console.log(JSON.stringify(result));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  // Database errors may include statement parameters. Do not print them.
  console.error(error instanceof OwnerAdminError ? error.code : "agent_admin_failed");
  process.exitCode = 1;
} finally { await closeDatabase().catch(() => { process.exitCode = 1; }); }
