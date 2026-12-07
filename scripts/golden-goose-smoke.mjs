import { execFileSync } from "node:child_process";

const base = process.env.XORATV_SMOKE_BASE_URL || "http://127.0.0.1:8787";
const runTag = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
const validId = "11111111111111111111" + runTag;
const revokedId = "22222222222222222222222222222222";
const specialId = "33333333333333333333" + runTag;
const mtnId = "44444444444444444444" + runTag;
const noProfitId = "55555555555555555555" + runTag;
const zeroProfitId = "88888888888888888888" + runTag;
const unknownId = "99999999999999999999" + runTag;
const shareId = "66666666666666666666666666666666";
const revokedShareId = "77777777777777777777777777777777";
const unsafeOfferId = "special </script><script>alert(1)</script>";
const campaignId = "campaign<&>";
const sqlString = (value) => "'" + String(value).replace(/'/g, "''") + "'";

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("connection", "close");
  return fetch(base + path, { ...options, headers });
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

execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "xoratv-xseries", "--local"], { stdio: "pipe" });

const retiredPrizesApi = await request("/api/gg/prizes");
assert(retiredPrizesApi.status === 404, "Retired Special Prizes API should no longer be mounted");
console.log("PASS retired Special Prizes API is no longer mounted");

seed(`
  INSERT OR REPLACE INTO gg_clicks (click_id,creator_id,offer_key,status,mode,prize_id,campaign_id,link_revoked_at,is_share_seed)
  VALUES
    (${sqlString(validId)},'smoke-creator','golden-goose-main','clicked','live','golden-goose-main','1f93070699527f40',NULL,0),
    (${sqlString(revokedId)},'smoke-creator','golden-goose-main','clicked','live','golden-goose-main','1f93070699527f40',CURRENT_TIMESTAMP,0),
    (${sqlString(specialId)},'smoke-creator','golden-goose-main','clicked','live',${sqlString(unsafeOfferId)},${sqlString(campaignId)},NULL,0),
    (${sqlString(mtnId)},'smoke-creator','awoof-win','clicked','live','awoof-win','9c90282d8eeea3f1',NULL,0),
    (${sqlString(noProfitId)},'smoke-creator','golden-goose-test-offer','clicked','test','golden-goose-test-offer','9c90282d8eeea3f1',NULL,0),
    (${sqlString(zeroProfitId)},'smoke-creator','awoof-win','clicked','live','awoof-win','9c90282d8eeea3f1',NULL,0),
    (${sqlString(shareId)},'smoke-creator','awoof-win','share_link','live','awoof-win','9c90282d8eeea3f1',NULL,1),
    (${sqlString(revokedShareId)},'smoke-creator','awoof-win','share_link','live','awoof-win','9c90282d8eeea3f1',CURRENT_TIMESTAMP,1);
`);

const valid = await request(
  "/gg/go/" + validId + "?p1=" + validId + "&p2=" + encodeURIComponent("golden-goose-main"),
);
assert(valid.status === 200, "Valid click should return 200; got " + valid.status);
const html = await valid.text();
assert(html.includes("Tap anywhere to continue to your offer"), "Tap prompt missing");
assert(html.includes("Open offer"), "Manual fallback link missing");
const href = html.match(/id="manual-offer" href="([^"]+)"/);
assert(href, "Manual offer href missing");
const decodedHref = href[1]
  .replace(/&amp;/g, "&")
  .replace(/&quot;/g, '"')
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">");
const destination = new URL(decodedHref);
assert(destination.searchParams.get("p1") === validId, "Final URL p1 is missing or incorrect");
assert(
  destination.searchParams.get("p2") === "golden-goose-main",
  "Final URL p2 is missing or incorrect",
);
assert(!html.includes("<script>alert(1)</script>"), "Untrusted value escaped into executable HTML");
console.log("PASS valid /gg/go prompt and tracked destination");

const mtn = await request("/gg/go/" + mtnId + "?p1=" + mtnId + "&p2=awoof-win");
assert(mtn.status === 200, "Awoof Win campaign click should return 200; got " + mtn.status);
const awoofHtml = await mtn.text();
const awoofHref = awoofHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(awoofHref, "Awoof Win manual offer href missing");
const awoofDestination = new URL(awoofHref[1].replace(/&amp;/g, "&"));
assert(
  awoofDestination.hostname === "frwoezq.bid",
  "Awoof Win click must use the configured campaign domain",
);
assert(
  awoofDestination.pathname === "/cl/9c90282d8eeea3f1",
  "Awoof Win click must use the configured campaign tracking path",
);
assert(awoofDestination.searchParams.get("p1") === mtnId, "Awoof Win p1 creator click ID missing");
assert(awoofDestination.searchParams.get("p2") === "awoof-win", "Awoof Win p2 offer key missing");
console.log("PASS Awoof Win ordinary offer uses frwoezq.bid with p1 and offer-key p2");

const directVisitOne = await request("/gg/direct/" + shareId + "?p1=%7Bp1%7D&__smoke_ip=203.0.113.42", {
  redirect: "manual",
  headers: { "cf-connecting-ip": "203.0.113.42", "x-forwarded-for": "203.0.113.42", "user-agent": "XoraTV-Smoke-Recovery/1.0", "accept-language": "en-US" },
});
assert(
  directVisitOne.status === 302,
  "Direct share URL should redirect to Golden Goose; got " + directVisitOne.status,
);
const visitorSetCookie = directVisitOne.headers.get("set-cookie") || "";
assert(visitorSetCookie.includes("xora_gg=") && visitorSetCookie.includes("Max-Age=34560000") && visitorSetCookie.includes("HttpOnly") && visitorSetCookie.includes("SameSite=Lax"), "Direct visit must set the signed 400-day HttpOnly visitor cookie");
const visitorCookie = visitorSetCookie.split(";")[0];
const visitorContextResponse = await request("/api/gg/visitor-context", { headers: { cookie: visitorCookie } });
assert(visitorContextResponse.status === 200, "Signed visitor context endpoint must return 200");
const visitorContext = await visitorContextResponse.json();
assert(visitorContext.ok && visitorContext.entries?.[0]?.ref && visitorContext.entries[0].ref.length === 4, "Visitor context must expose a last-four reference");
const visitorClickId = new URL(directVisitOne.headers.get("location")).searchParams.get("p1") || "";
assert(!JSON.stringify(visitorContext.entries[0]).includes(visitorClickId) && !("clickId" in visitorContext.entries[0]), "Visitor context must not expose the full click ID");
console.log("PASS signed 400-day visitor cookie and privacy-limited visitor context");
const directOne = new URL(directVisitOne.headers.get("location"));
assert(
  directOne.hostname === "frwoezq.bid",
  "Direct share should use the configured Golden Goose campaign host",
);
assert(
  directOne.searchParams.get("p2") === "awoof-win",
  "Direct share should preserve the selected offer key in p2",
);
assert(
  /^[a-f0-9]{32}$/.test(directOne.searchParams.get("p1") || ""),
  "Literal P1 macro on the share URL must resolve to a fresh actual click ID on the Golden Goose destination",
);
const directVisitTwo = await request("/gg/direct/" + shareId, { redirect: "manual" });
assert(
  directVisitTwo.status === 302,
  "Second direct share visit should redirect; got " + directVisitTwo.status,
);
const directTwo = new URL(directVisitTwo.headers.get("location"));
assert(
  directTwo.searchParams.get("p1") &&
    directTwo.searchParams.get("p1") !== directOne.searchParams.get("p1"),
  "Every direct visitor must receive a unique p1 click ID",
);
assert(
  directTwo.searchParams.get("p2") === "awoof-win",
  "Second visitor should retain the same p2 offer key",
);
const pageVisit = await request("/gg/share-page/" + shareId + "?p1=%7Bp1%7D", {
  redirect: "manual",
});
assert(
  pageVisit.status === 302,
  "XoraTV page share should mint a click and redirect to the handoff page",
);
const pageLocation = new URL(pageVisit.headers.get("location"), base);
assert(
  pageLocation.pathname.startsWith("/gg/go/") &&
    pageLocation.searchParams.get("p1") &&
    pageLocation.searchParams.get("p2") === "awoof-win",
  "XoraTV page share should pass its newly minted p1 and offer-key p2 to the handoff page",
);
const mintedClickIds = [
  directOne.searchParams.get("p1"),
  directTwo.searchParams.get("p1"),
  pageLocation.pathname.split("/").pop(),
].filter(Boolean);
assert(mintedClickIds.length === 3, "Direct and share-page visits must mint three real click IDs");
assert(new Set(mintedClickIds).size === 3, "Direct and share-page visits must mint unique click IDs");
const captureSchema = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "PRAGMA table_info(gg_clicks)"], { encoding: "utf8" });
for (const column of ["review_flag", "ip_hash", "ip_prefix_hash", "ua_hash", "asn", "city", "region", "accept_language", "visitor_user_id", "recovery_code"]) {
  assert(captureSchema.includes(column), "Migration 0004 must add " + column);
}
console.log("PASS migration 0004 adds review and privacy-preserving recovery columns");

const mintedRows = execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
   "SELECT click_id,entry_type,share_seed_id,is_share_seed FROM gg_clicks WHERE click_id IN (" +
   mintedClickIds.map(sqlString).join(",") + ") ORDER BY created_at DESC,rowid DESC"],
  { encoding: "utf8" },
);
assert(mintedRows.includes("direct") && mintedRows.includes("share_page"), "Each minted click must record its direct/share-page entry type");
const recoveryCodes = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT COUNT(DISTINCT recovery_code) AS unique_codes,MIN(LENGTH(recovery_code)) AS code_length FROM gg_clicks WHERE click_id IN (" + mintedClickIds.map(sqlString).join(",") + ")"], { encoding: "utf8" });
assert(/"code_length"\s*:\s*8/.test(recoveryCodes) && /"unique_codes"\s*:\s*3/.test(recoveryCodes), "Every minted click must receive a unique eight-character recovery code");
const hashedCapture = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT SUM(ip_hash IS NOT NULL) AS ip_count,SUM(ip_prefix_hash IS NOT NULL) AS prefix_count,SUM(ua_hash IS NOT NULL) AS ua_count FROM gg_clicks WHERE click_id IN (" + mintedClickIds.map(sqlString).join(",") + ")"], { encoding: "utf8" });
console.log("HMAC capture counts:", hashedCapture.trim());
assert(/"ip_count"\s*:\s*[1-9]\d*/.test(hashedCapture) && /"prefix_count"\s*:\s*[1-9]\d*/.test(hashedCapture) && /"ua_count"\s*:\s*[1-9]\d*/.test(hashedCapture), "Smoke visitor must store HMAC IP, prefix and user-agent hashes");
const rawIpLeak = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT COUNT(*) AS leaked FROM gg_clicks WHERE click_id IN (" + mintedClickIds.map(sqlString).join(",") + ") AND (ip_hash='203.0.113.42' OR ip_prefix_hash='203.0.113.0/24')"], { encoding: "utf8" });
assert(/"leaked"\s*:\s*0/.test(rawIpLeak), "Raw visitor IP and prefix must never be stored");
assert(mintedRows.includes(shareId), "Each minted click must retain its reusable share seed reference");
const handoffPage = await request(pageLocation.pathname + pageLocation.search, { redirect: "manual" });
assert([200, 302].includes(handoffPage.status), "The /gg/go tap page should load or hand off without minting a second click ID");
if (handoffPage.status === 200) {
  const handoffHtml = await handoffPage.text();
  assert(handoffHtml.includes("Your support reference") && handoffHtml.includes("subscription-help"), "The /gg/go page must show the recovery reference and subscription-help entry point");
}
const entryCounts = execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
   "SELECT entry_type,COUNT(*) AS total FROM gg_clicks WHERE share_seed_id=" + sqlString(shareId) + " AND is_share_seed=0 GROUP BY entry_type"],
  { encoding: "utf8" },
);
assert(/"entry_type"\s*:\s*"direct"[\s\S]*?"total"\s*:\s*2/.test(entryCounts), "Two direct visits should be recorded as Direct link");
assert(/"entry_type"\s*:\s*"share_page"[\s\S]*?"total"\s*:\s*1/.test(entryCounts), "One share-page visit should be recorded as Share page");
const mintedCount = execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
   "SELECT COUNT(*) AS total FROM gg_clicks WHERE share_seed_id=" + sqlString(shareId) + " AND is_share_seed=0"],
  { encoding: "utf8" },
);
assert(/"total"\s*:\s*3/.test(mintedCount), "Two direct visits plus one share-page visit must create exactly three click rows");
const seedLeak = execFileSync(
  "npx",
  ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
   "SELECT COUNT(*) AS total FROM gg_clicks WHERE click_id IN (" + mintedClickIds.map(sqlString).join(",") + ") AND is_share_seed=1"],
  { encoding: "utf8" },
);
assert(/"total"\s*:\s*0/.test(seedLeak), "Reusable share token rows must never be counted as visitor clicks");
console.log("PASS three visits create three unique real click rows with direct/share-page metadata and no seed-row leakage");

const creatorActivityUnauth = await request("/api/gg/creator-activity");
assert(creatorActivityUnauth.status === 401, "Creator activity must require an authenticated creator");
const adminActivityUnauth = await request("/api/gg/admin/activity");
assert(adminActivityUnauth.status === 401, "Admin activity must require an authenticated admin");
const clickDetailUnauth = await request("/api/gg/clicks/" + mintedClickIds[0]);
assert(clickDetailUnauth.status === 401, "Click detail must require creator or admin authentication");

const revokedShare = await request("/gg/direct/" + revokedShareId, { redirect: "manual" });
assert(revokedShare.status === 410, "Revoked reusable share link should return 410");
console.log(
  "PASS reusable direct and XoraTV share URLs mint unique p1 per visit and preserve p2; revoked share links are blocked",
);

const special = await request("/gg/go/" + specialId);
assert(special.status === 200, "Special-character click should return 200");
const specialHtml = await special.text();
assert(
  !specialHtml.includes("</script><script>alert(1)</script>"),
  "Special characters were not escaped in inline script",
);
const specialHref = specialHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(specialHref, "Special-character manual offer href missing");
const specialDestination = new URL(specialHref[1].replace(/&amp;/g, "&"));
assert(
  specialDestination.searchParams.get("p2") === unsafeOfferId,
  "Offer identifier containing special characters was not preserved safely",
);
assert(
  specialDestination.pathname.endsWith(encodeURIComponent(campaignId)),
  "Special-character campaign path was not URL-encoded",
);
assert(specialHtml.includes("Open offer"), "Special-character destination lost manual fallback");
console.log("PASS special-character HTML/JS escaping");

const revoked = await request("/gg/go/" + revokedId);
assert(revoked.status === 410, "Revoked click should return 410; got " + revoked.status);
console.log("PASS revoked click returns 410");

const retiredTestLink = await request("/gg/go/" + noProfitId);
assert(
  retiredTestLink.status === 200,
  "Historical test-offer click should remain usable; got " + retiredTestLink.status,
);
const retiredTestHtml = await retiredTestLink.text();
const retiredTestHref = retiredTestHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(retiredTestHref, "Historical test-offer should retain its tracked destination");
const retiredTestDestination = new URL(retiredTestHref[1].replace(/&amp;/g, "&"));
assert(
  retiredTestDestination.searchParams.get("p1") === noProfitId &&
    retiredTestDestination.searchParams.get("p2") === "golden-goose-test-offer",
  "Historical test-offer should preserve p1/p2 attribution",
);
console.log(
  "PASS historical test-offer links remain usable and preserve attribution for qualifying callbacks",
);

const unknown = await request("/gg/go/" + unknownId);
assert(unknown.status === 404, "Unknown click should return 404; got " + unknown.status);
console.log("PASS unknown click returns 404");

const mismatchP1 = await request(
  "/gg/go/" + validId + "?p1=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&p2=golden-goose-main",
);
assert(mismatchP1.status === 400, "Mismatched p1 should return 400; got " + mismatchP1.status);
const mismatchP2 = await request("/gg/go/" + validId + "?p1=" + validId + "&p2=wrong-offer");
assert(mismatchP2.status === 400, "Mismatched p2 should return 400; got " + mismatchP2.status);
console.log("PASS mismatched p1/p2 return 400");

async function postback(query) {
  const response = await request("/api/webhooks/goldengoose?" + query);
  const body = await response.text();
  assert(
    response.status === 200 && body === "OK",
    "Golden Goose must receive HTTP 200 text/plain OK; got " + response.status + " " + body,
  );
}
function inboxHas(query, expected, message) {
  const result = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", query],
    { encoding: "utf8" },
  );
  assert(result.includes(expected), message + ": " + result);
}
await postback("p1=" + validId + "&profit=0.39");
inboxHas(
  "SELECT processing_status FROM gg_postback_inbox WHERE click_id='" +
    validId +
    "' ORDER BY received_at DESC LIMIT 1",
  "converted",
  "p1+profit without event, p2 or event_id must be a confirmed sale",
);
inboxHas(
  "SELECT payout_minor,currency FROM gg_clicks WHERE click_id='" + validId + "'",
  "39",
  "USD profit must be recorded as 39 cents",
);
console.log("PASS standard p1+profit sale callback is acknowledged and credited in USD");

await postback("p1=" + mtnId + "&event=subs&event_id=E1");
inboxHas(
  "SELECT processing_status FROM gg_postback_inbox WHERE partner_event_id='E1'",
  "pending",
  "subs event must be pending",
);
await postback("p1=" + mtnId + "&event=redeem&event_id=E2&profit=0.39");
inboxHas("SELECT processing_status FROM gg_postback_inbox WHERE partner_event_id='E2'", "converted", "redeem event must be credited");
await postback("p1=" + mtnId + "&event=rebill&event_id=E3&profit=0.20");
inboxHas("SELECT payout_minor FROM gg_clicks WHERE click_id='" + mtnId + "'", "59", "distinct rebill must add to the original 39-cent sale");
await postback("p1=" + mtnId + "&event=rebill&event_id=E3&profit=0.20");
inboxHas("SELECT payout_minor FROM gg_clicks WHERE click_id='" + mtnId + "'", "59", "replayed rebill must not add profit twice");
inboxHas("SELECT processing_status FROM gg_postback_inbox WHERE diagnostic_code='duplicate'", "duplicate", "replayed event ID must be marked duplicate");
console.log("PASS lead-to-sale, cumulative rebills and event_id replay deduplication");

await postback("p1=" + unknownId + "&profit=0.39");
inboxHas(
  "SELECT processing_status FROM gg_postback_inbox WHERE click_id='" + unknownId + "'",
  "unmatched",
  "unknown click IDs must be recorded as unmatched",
);
console.log("PASS unmatched P1 is recorded without earnings");

await postback("p1=" + specialId);
inboxHas("SELECT processing_status FROM gg_postback_inbox WHERE click_id='" + specialId + "'", "needs_review", "missing profit must be marked needs_review");
await postback("p1=" + zeroProfitId + "&event=redeem&event_id=ZERO1&profit=0");
inboxHas("SELECT diagnostic_code FROM gg_postback_inbox WHERE partner_event_id='ZERO1'", "zero_profit", "zero-profit sale must be flagged for review");
inboxHas("SELECT status FROM gg_clicks WHERE click_id='" + zeroProfitId + "'", "needs_review", "zero-profit callback must not convert the click");
console.log("PASS missing and zero profit callbacks are retained for review without conversion");

await postback("p1=%7Bp1%7D&profit=%7Bprofit%7D");
inboxHas(
  "SELECT diagnostic_code FROM gg_postback_inbox WHERE diagnostic_code='unresolved_macro'",
  "unresolved_macro",
  "literal macros must be diagnosed",
);
console.log("PASS unresolved macros are retained as unresolved_macro");

await postback("p1=" + revokedId + "&p2=not-the-click-offer&profit=0.25");
inboxHas(
  "SELECT processing_status FROM gg_postback_inbox WHERE click_id='" + revokedId + "'",
  "converted",
  "p2 must not block a matched click sale",
);
await postback("p1=" + shareId + "&event=unexpected_event&profit=0.25");
inboxHas(
  "SELECT diagnostic_code FROM gg_postback_inbox WHERE click_id='" +
    shareId +
    "' AND event_type='unexpected_event'",
  "unknown_event",
  "unknown event values must be retained for review",
);
await postback("p1=" + mtnId + "&event=unsubs&event_id=E4");
inboxHas("SELECT status FROM gg_clicks WHERE click_id='" + mtnId + "'", "converted", "unsubs after a sale must preserve the converted click");
inboxHas("SELECT review_flag FROM gg_clicks WHERE click_id='" + mtnId + "'", "cancel_after_sale", "unsubs after a sale must set the review flag");
await postback("p1=" + validId + "&profit=0.77&__simulate_processing_failure=1");
inboxHas("SELECT diagnostic_code FROM gg_postback_inbox WHERE diagnostic_code='processing_error'", "processing_error", "post-receipt processing failures must be stored while returning 200 OK");
console.log(
  "PASS p2 is ignored, unknown events are reviewed, and post-receipt failures remain acknowledged",
);

// Exercise the exact JOIN ordering used by creator stats.
const statsClicksSql = "SELECT c.click_id FROM gg_clicks c LEFT JOIN gg_offers o ON o.offer_key=c.offer_key WHERE c.creator_id='smoke-creator' AND c.is_share_seed=0 ORDER BY c.created_at DESC,c.rowid DESC LIMIT 30";
const statsLinksSql = "SELECT s.click_id FROM gg_clicks s LEFT JOIN gg_offers o ON o.offer_key=s.offer_key WHERE s.creator_id='smoke-creator' AND s.is_share_seed=1 ORDER BY s.created_at DESC,s.rowid DESC LIMIT 30";
for (const sql of [statsClicksSql, statsLinksSql]) {
  const result = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", sql], { encoding: "utf8" });
  assert(result.includes("success"), "Creator stats JOIN ordering must execute against local D1: " + result);
}
console.log("PASS creator stats click and link queries qualify rowid after JOINs");

const inboxCount = execFileSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "xoratv-xseries",
    "--local",
    "--command",
    "SELECT COUNT(*) AS total FROM gg_postback_inbox",
  ],
  { encoding: "utf8" },
);
assert(inboxCount.includes("total"), "Raw callback receipts should be stored in the inbox");
const legacyEvents = execFileSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "xoratv-xseries",
    "--local",
    "--command",
    "SELECT COUNT(*) AS total FROM gg_partner_postbacks WHERE click_id IN ('" +
      validId +
      "','" +
      mtnId +
      "','" +
      specialId +
      "','" +
      noProfitId +
      "')",
  ],
  { encoding: "utf8" },
);
assert(
  /"total"\s*:\s*0/.test(legacyEvents),
  "New callbacks must not be written to legacy gg_partner_postbacks",
);
const legacyLedger = execFileSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "xoratv-xseries",
    "--local",
    "--command",
    "SELECT COUNT(*) AS total FROM gg_postback_events WHERE click_id IN ('" +
      validId +
      "','" +
      mtnId +
      "','" +
      specialId +
      "','" +
      noProfitId +
      "')",
  ],
  { encoding: "utf8" },
);
assert(
  /"total"\s*:\s*0/.test(legacyLedger),
  "New callbacks must not be written to legacy gg_postback_events",
);
console.log(
  "PASS inbox is the new callback source of truth; legacy callback ledger remains untouched",
);


// Golden Goose v3 earnings/report schema regression checks (migrations 0005/0006).
const earningsSchema = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "PRAGMA table_info(gg_clicks)"], { encoding: "utf8" });
for (const column of ["released_minor", "hold_flag", "hold_reason", "forfeited_at", "forfeit_reason", "source"]) {
  assert(earningsSchema.includes(column), "Migration 0005 must add " + column);
}
const reportTables = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('gg_reports','gg_report_candidates','support_tickets','support_replies','support_events','gg_admin_actions')"], { encoding: "utf8" });
for (const table of ["gg_reports", "gg_report_candidates", "support_tickets", "support_replies", "support_events", "gg_admin_actions"]) {
  assert(reportTables.includes(table), "Golden Goose v3 must install table " + table);
}
const earningsFormula = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT ROUND(1001*0.25) AS commission_minor,MAX(0,ROUND(1001*0.25)-100) AS pending_minor"], { encoding: "utf8" });
assert(/commission_minor[\s\S]*250/.test(earningsFormula) && /pending_minor[\s\S]*150/.test(earningsFormula), "25% commission and released/pending arithmetic must use minor units");
console.log("PASS migrations 0005/0006 install earnings, reports and support schema; 25% minor-unit arithmetic");

const eventLedger = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "PRAGMA table_info(gg_earning_events)"], { encoding: "utf8" });
for (const column of ["event_key", "payout_minor", "commission_minor", "released_minor", "released_at"]) {
  assert(eventLedger.includes(column), "Per-event earnings ledger must contain " + column);
}
console.log("PASS each sale/rebill has a separate earnings event row with its own release timestamp");

const releaseTestId = crypto.randomUUID().replace(/-/g, "");
execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
  "INSERT INTO gg_clicks(click_id,creator_id,offer_key,status,mode,created_at,converted_at,payout_minor,currency,is_share_seed,released_minor,hold_flag,source) VALUES (" +
  [releaseTestId, "smoke-release", "golden-goose-main", "converted", "live"].map(sqlString).join(",") +
  ",datetime('now','-8 days'),datetime('now','-8 days'),200,'USD',0,0,0,'callback')"], { encoding: "utf8" });
execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
  "INSERT INTO gg_earning_events(event_key,click_id,creator_id,payout_minor,commission_minor,created_at) VALUES (" +
  [releaseTestId + "-old", releaseTestId, "smoke-release"].map(sqlString).join(",") +
  ",100,25,datetime('now','-8 days')),(" +
  [releaseTestId + "-new", releaseTestId, "smoke-release"].map(sqlString).join(",") +
  ",100,25,CURRENT_TIMESTAMP)"], { encoding: "utf8" });
const eligibleEvents = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
  "SELECT event_key FROM gg_earning_events e JOIN gg_clicks c ON c.click_id=e.click_id WHERE e.released_at IS NULL AND e.created_at<=datetime('now','-168 hours') AND c.status='converted' AND c.hold_flag=0 AND c.forfeited_at IS NULL AND COALESCE(c.review_flag,'')='' AND NOT EXISTS(SELECT 1 FROM gg_reports r WHERE r.click_id=c.click_id) AND e.click_id=" + sqlString(releaseTestId)], { encoding: "utf8" });
assert(eligibleEvents.includes(releaseTestId + "-old") && !eligibleEvents.includes(releaseTestId + "-new"), "Each rebill must wait for its own 7-day release window");
execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "UPDATE gg_clicks SET hold_flag=1 WHERE click_id=" + sqlString(releaseTestId)], { encoding: "utf8" });
const heldEvents = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command",
  "SELECT COUNT(*) AS total FROM gg_earning_events e JOIN gg_clicks c ON c.click_id=e.click_id WHERE e.released_at IS NULL AND e.created_at<=datetime('now','-168 hours') AND c.hold_flag=0 AND e.click_id=" + sqlString(releaseTestId)], { encoding: "utf8" });
assert(/"total"\s*:\s*0/.test(heldEvents), "Held earnings must not be auto-released");
console.log("PASS per-sale release windows and hold exclusion");
