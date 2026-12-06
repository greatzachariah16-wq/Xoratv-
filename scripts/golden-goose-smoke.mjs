import { execFileSync } from "node:child_process";

const base = process.env.XORATV_SMOKE_BASE_URL || "http://127.0.0.1:8787";
const runTag = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const validId = "11111111111111111111" + runTag;
const revokedId = "22222222222222222222222222222222";
const specialId = "33333333333333333333" + runTag;
const mtnId = "44444444444444444444" + runTag;
const noProfitId = "55555555555555555555" + runTag;
const unknownId = "99999999999999999999" + runTag;
const shareId = "66666666666666666666666666666666";
const revokedShareId = "77777777777777777777777777777777";
const unsafeOfferId = "special </script><script>alert(1)</script>";
const campaignId = "campaign<&>";
const sqlString = (value) => "'" + String(value).replace(/'/g, "''") + "'";

async function request(path, options) {
  return fetch(base + path, options);
}
function seed(sql) {
  execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", sql],
    { stdio: "pipe" },
  );
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// First request initializes the D1 tables in the local preview runtime.
const warmup = await request("/gg/go/" + unknownId);
if (warmup.status !== 404)
  throw new Error(
    "Unknown click should return 404 after table initialization; got " + warmup.status,
  );

const retiredPrizesApi = await request("/api/gg/prizes");
assert(retiredPrizesApi.status === 404, "Retired Special Prizes API should no longer be mounted");
console.log("PASS retired Special Prizes API is no longer mounted");

seed(`
  INSERT OR REPLACE INTO gg_clicks (click_id,creator_id,offer_key,status,mode,prize_id,campaign_id,link_revoked_at,is_share_seed)
  VALUES
    (${sqlString(validId)},'smoke-creator','golden-goose-main','clicked','live','golden-goose-main','1f93070699527f40',NULL,0),
    (${sqlString(revokedId)},'smoke-creator','golden-goose-main','clicked','live','golden-goose-main','1f93070699527f40'...[truncated]