import { execFileSync } from "node:child_process";

const base = process.env.XORATV_SMOKE_BASE_URL || "http://127.0.0.1:8787";
const validId = "11111111111111111111111111111111";
const revokedId = "22222222222222222222222222222222";
const specialId = "33333333333333333333333333333333";
const mtnId = "44444444444444444444444444444444";
const noProfitId = "55555555555555555555555555555555";
const unknownId = "99999999999999999999999999999999";
const shareId = "66666666666666666666666666666666";
const revokedShareId = "77777777777777777777777777777777";
const unsafeOfferId = "special </script><script>alert(1)</script>";
const campaignId = "campaign<&>";
const sqlString = value => "'" + String(value).replace(/'/g, "''") + "'";

async function request(path, options) {
  return fetch(base + path, options);
}
function seed(sql) {
  execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", sql], { stdio: "pipe" });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// First request initializes the D1 tables in the local preview runtime.
const warmup = await request("/gg/go/" + unknownId);
if (warmup.status !== 404) throw new Error("Unknown click should return 404 after table initialization; got " + warmup.status);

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
    (${sqlString(shareId)},'smoke-creator','awoof-win','share_link','live','awoof-win','9c90282d8eeea3f1',NULL,1),
    (${sqlString(revokedShareId)},'smoke-creator','awoof-win','share_link','live','awoof-win','9c90282d8eeea3f1',CURRENT_TIMESTAMP,1);
`);

const valid = await request("/gg/go/" + validId + "?p1=" + validId + "&p2=" + encodeURIComponent("golden-goose-main"));
assert(valid.status === 200, "Valid click should return 200; got " + valid.status);
const html = await valid.text();
assert(html.includes("Tap anywhere to continue to your offer"), "Tap prompt missing");
assert(html.includes("Open offer"), "Manual fallback link missing");
const href = html.match(/id="manual-offer" href="([^"]+)"/);
assert(href, "Manual offer href missing");
const decodedHref = href[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const destination = new URL(decodedHref);
assert(destination.searchParams.get("p1") === validId, "Final URL p1 is missing or incorrect");
assert(destination.searchParams.get("p2") === "golden-goose-main", "Final URL p2 is missing or incorrect");
assert(!html.includes("<script>alert(1)</script>"), "Untrusted value escaped into executable HTML");
console.log("PASS valid /gg/go prompt and tracked destination");

const mtn = await request("/gg/go/" + mtnId + "?p1=" + mtnId + "&p2=awoof-win");
assert(mtn.status === 200, "Awoof Win campaign click should return 200; got " + mtn.status);
const awoofHtml = await mtn.text();
const awoofHref = awoofHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(awoofHref, "Awoof Win manual offer href missing");
const awoofDestination = new URL(awoofHref[1].replace(/&amp;/g, "&"));
assert(awoofDestination.hostname === "frwoezq.bid", "Awoof Win click must use the configured campaign domain");
assert(awoofDestination.pathname === "/cl/9c90282d8eeea3f1", "Awoof Win click must use the configured campaign tracking path");
assert(awoofDestination.searchParams.get("p1") === mtnId, "Awoof Win p1 creator click ID missing");
assert(awoofDestination.searchParams.get("p2") === "awoof-win", "Awoof Win p2 offer key missing");
console.log("PASS Awoof Win ordinary offer uses frwoezq.bid with p1 and offer-key p2");

const directVisitOne = await request("/gg/direct/" + shareId + "?p1=%7Bp1%7D", { redirect: "manual" });
assert(directVisitOne.status === 302, "Direct share URL should redirect to Golden Goose; got " + directVisitOne.status);
const directOne = new URL(directVisitOne.headers.get("location"));
assert(directOne.hostname === "frwoezq.bid", "Direct share should use the configured Golden Goose campaign host");
assert(directOne.searchParams.get("p2") === "awoof-win", "Direct share should preserve the selected offer key in p2");
assert(/^[a-f0-9]{32}$/.test(directOne.searchParams.get("p1") || ""), "Literal P1 macro on the share URL must resolve to a fresh actual click ID on the Golden Goose destination");
const directVisitTwo = await request("/gg/direct/" + shareId, { redirect: "manual" });
assert(directVisitTwo.status === 302, "Second direct share visit should redirect; got " + directVisitTwo.status);
const directTwo = new URL(directVisitTwo.headers.get("location"));
assert(directTwo.searchParams.get("p1") && directTwo.searchParams.get("p1") !== directOne.searchParams.get("p1"), "Every direct visitor must receive a unique p1 click ID");
assert(directTwo.searchParams.get("p2") === "awoof-win", "Second visitor should retain the same p2 offer key");
const pageVisit = await request("/gg/share-page/" + shareId + "?p1=%7Bp1%7D", { redirect: "manual" });
assert(pageVisit.status === 302, "XoraTV page share should mint a click and redirect to the handoff page");
const pageLocation = new URL(pageVisit.headers.get("location"), base);
assert(pageLocation.pathname.startsWith("/gg/go/") && pageLocation.searchParams.get("p1") && pageLocation.searchParams.get("p2") === "awoof-win", "XoraTV page share should pass its newly minted p1 and offer-key p2 to the handoff page");
const revokedShare = await request("/gg/direct/" + revokedShareId, { redirect: "manual" });
assert(revokedShare.status === 410, "Revoked reusable share link should return 410");
console.log("PASS reusable direct and XoraTV share URLs mint unique p1 per visit and preserve p2; revoked share links are blocked");

const special = await request("/gg/go/" + specialId);
assert(special.status === 200, "Special-character click should return 200");
const specialHtml = await special.text();
assert(!specialHtml.includes("</script><script>alert(1)</script>"), "Special characters were not escaped in inline script");
const specialHref = specialHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(specialHref, "Special-character manual offer href missing");
const specialDestination = new URL(specialHref[1].replace(/&amp;/g, "&"));
assert(specialDestination.searchParams.get("p2") === unsafeOfferId, "Offer identifier containing special characters was not preserved safely");
assert(specialDestination.pathname.endsWith(encodeURIComponent(campaignId)), "Special-character campaign path was not URL-encoded");
assert(specialHtml.includes("Open offer"), "Special-character destination lost manual fallback");
console.log("PASS special-character HTML/JS escaping");

const revoked = await request("/gg/go/" + revokedId);
assert(revoked.status === 410, "Revoked click should return 410; got " + revoked.status);
console.log("PASS revoked click returns 410");

const retiredTestLink = await request("/gg/go/" + noProfitId);
assert(retiredTestLink.status === 200, "Historical test-offer click should remain usable; got " + retiredTestLink.status);
const retiredTestHtml = await retiredTestLink.text();
const retiredTestHref = retiredTestHtml.match(/id="manual-offer" href="([^"]+)"/);
assert(retiredTestHref, "Historical test-offer should retain its tracked destination");
const retiredTestDestination = new URL(retiredTestHref[1].replace(/&amp;/g, "&"));
assert(retiredTestDestination.searchParams.get("p1") === noProfitId && retiredTestDestination.searchParams.get("p2") === "golden-goose-test-offer", "Historical test-offer should preserve p1/p2 attribution");
console.log("PASS historical test-offer links remain usable and preserve attribution for qualifying callbacks");

const unknown = await request("/gg/go/" + unknownId);
assert(unknown.status === 404, "Unknown click should return 404; got " + unknown.status);
console.log("PASS unknown click returns 404");

const mismatchP1 = await request("/gg/go/" + validId + "?p1=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&p2=golden-goose-main");
assert(mismatchP1.status === 400, "Mismatched p1 should return 400; got " + mismatchP1.status);
const mismatchP2 = await request("/gg/go/" + validId + "?p1=" + validId + "&p2=wrong-offer");
assert(mismatchP2.status === 400, "Mismatched p2 should return 400; got " + mismatchP2.status);
console.log("PASS mismatched p1/p2 return 400");

const postback = await request("/api/webhooks/goldengoose?p1=" + validId + "&p2=golden-goose-main&event=conversion&event_id=gg-smoke-event&profit=0.39");
assert(postback.status === 200, "Valid postback should return 200; got " + postback.status);
const postbackBody = await postback.json();
assert(postbackBody.processingStatus === "converted" && postbackBody.earningsCredited === true && postbackBody.creatorCommissionMinor === 10, "A normal Golden Goose conversion should record a verified creator commission");
const logged = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT processing_status FROM gg_partner_postbacks WHERE event_key = 'gg:gg-smoke-event'"], { encoding: "utf8" });
assert(logged.includes("accepted"), "Postback event should be recorded as accepted after attribution and event validation");
console.log("PASS verified conversion records a creator commission");

const duplicatePostback = await request("/api/webhooks/goldengoose?p1=" + validId + "&p2=golden-goose-main&event=conversion&event_id=gg-smoke-event&profit=0.39");
assert(duplicatePostback.status === 200, "Duplicate callback should still be acknowledged; got " + duplicatePostback.status);
const duplicateBody = await duplicatePostback.json();
assert(duplicateBody.duplicate === true && duplicateBody.diagnosticCode === "duplicate_partner_event", "Duplicate partner event should be identified");
console.log("PASS duplicate partner event is acknowledged and diagnosed without reprocessing");

const sparsePostback = await request("/api/webhooks/goldengoose?p1=" + mtnId + "&event=conversion&profit=0.39");
assert(sparsePostback.status === 200, "Sparse Golden Goose callback should be retained; got " + sparsePostback.status);
const sparseBody = await sparsePostback.json();
assert(sparseBody.diagnosticCode === "conversion_recorded" && sparseBody.clickMatched && sparseBody.offerIdInferred && sparseBody.earningsCredited, "Awoof Win callback should resolve its stored offer and record a verified conversion");
console.log("PASS callback resolves stored offer ID and records a verified conversion");

const noProfitPostback = await request("/api/webhooks/goldengoose?p1=" + noProfitId + "&p2=golden-goose-test-offer&event=conversion&event_id=gg-smoke-test-pending&profit=%7Bprofit%7D");
assert(noProfitPostback.status === 200, "Test-offer callback with unresolved profit should be acknowledged");
const noProfitBody = await noProfitPostback.json();
assert(noProfitBody.diagnosticCode === "conversion_recorded_pending_payout" && noProfitBody.earningsCredited === true && noProfitBody.creatorCommissionMinor === 0, "Matched test callbacks must create a zero-value creator earnings record while payout is unresolved");
const testPayoutPostback = await request("/api/webhooks/goldengoose?p1=" + noProfitId + "&p2=golden-goose-test-offer&event=conversion&event_id=gg-smoke-test-paid&profit=%240.39%20USD");
assert(testPayoutPostback.status === 200, "Later numeric payout callback should be acknowledged");
const testPayoutBody = await testPayoutPostback.json();
assert(testPayoutBody.diagnosticCode === "conversion_recorded" && testPayoutBody.earningsCredited === true && testPayoutBody.creatorCommissionMinor === 10, "Later numeric test payout must update the same creator earnings record");
console.log("PASS test-offer callbacks create creator earnings and later numeric payout updates the same record");

const aliasPostback = await request("/api/webhooks/goldengoose?click_id=" + validId + "&offer_id=golden-goose-main&event_type=subscription&payout=0.39&vendor_extra=sample&password=secret-value");
assert(aliasPostback.status === 200, "Alias callback should be accepted for diagnosis; got " + aliasPostback.status);
const aliasBody = await aliasPostback.json();
assert(aliasBody.clickMatched && aliasBody.clickIdSource === "click_id", "click_id alias should resolve to the stored Xora click");
assert(aliasBody.unknownParameters.includes("vendor_extra"), "Unknown partner parameter should be reported");
console.log("PASS alternate parameter aliases are recognized and unknown fields are preserved");
const aliasStored = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT unknown_fields_json, raw_fields_json FROM gg_postback_inbox WHERE request_id = '" + aliasBody.requestId + "'"], { encoding: "utf8" });
assert(aliasStored.includes("vendor_extra") && aliasStored.includes("[redacted]") && !aliasStored.includes("secret-value"), "Unknown fields should be stored while sensitive values are redacted");
console.log("PASS unknown fields persist and sensitive values are redacted");

const unmatchedPostback = await request("/api/webhooks/goldengoose?p1=" + unknownId + "&p2=golden-goose-main&event=subs&profit=0.39");
assert(unmatchedPostback.status === 200, "Unmatched click callback should be acknowledged and retained; got " + unmatchedPostback.status);
const unmatchedBody = await unmatchedPostback.json();
assert(unmatchedBody.diagnosticCode === "unmatched_click_id" && unmatchedBody.earningsCredited === false, "Unmatched click should be diagnosed without credit");
console.log("PASS unmatched click ID is retained for investigation");

const missingClickPostback = await request("/api/webhooks/goldengoose?event=subscription&profit=0.39");
assert(missingClickPostback.status === 200, "Callback without click ID should be retained; got " + missingClickPostback.status);
const missingClickBody = await missingClickPostback.json();
assert(missingClickBody.diagnosticCode === "missing_click_id", "Missing click ID should be diagnosed instead of rejected");
const inbox = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT COUNT(*) AS total FROM gg_postback_inbox"], { encoding: "utf8" });
assert(inbox.includes('"total"') || inbox.includes("total"), "Postback inbox table should contain diagnostic records");
const missingStored = execFileSync("npx", ["wrangler", "d1", "execute", "xoratv-xseries", "--local", "--command", "SELECT diagnostic_code FROM gg_postback_inbox WHERE request_id = '" + missingClickBody.requestId + "'"], { encoding: "utf8" });
assert(missingStored.includes("missing_click_id"), "Missing click diagnostic should be persisted in D1");
console.log("PASS missing click ID is acknowledged and stored in the diagnostic inbox");

