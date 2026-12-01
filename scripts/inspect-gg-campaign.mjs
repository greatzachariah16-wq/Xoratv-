import puppeteer from "puppeteer";
import chromium from "@sparticuz/chromium";

const origin = process.env.GG_PROBE_ORIGIN || "https://app.xoratv.workers.dev";
const target = new URL("/gg-campaign-probe.html?p1=0123456789abcdef0123456789abcdef&p2=TEST-PRIZE-001", origin).toString();
const captures = [];
const browser = await puppeteer.launch({
  args: chromium.args,
  defaultViewport: { width: 1280, height: 800 },
  executablePath: await chromium.executablePath(),
  headless: true,
});
try {
  const page = await browser.newPage();
  page.on("request", (request) => {
    if (request.url().includes("lzygaeg.pro/bc/")) {
      captures.push({
        kind: "request",
        url: request.url(),
        resourceType: request.resourceType(),
        headers: request.headers(),
        redirectChain: request.redirectChain().map((item) => item.url()),
      });
    }
  });
  page.on("response", async (response) => {
    if (!response.url().includes("lzygaeg.pro/bc/")) return;
    let body = "";
    try {
      body = await response.text();
    } catch (error) {
      body = "[response body unavailable: " + String(error) + "]";
    }
    captures.push({
      kind: "response",
      url: response.url(),
      status: response.status(),
      headers: response.headers(),
      body: body.slice(0, 100000),
    });
  });
  page.on("console", (message) => {
    if (message.type() === "error") captures.push({ kind: "console-error", text: message.text() });
  });
  page.on("pageerror", (error) => captures.push({ kind: "page-error", text: error.message }));
  await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 45000 });
  const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 45000 });
  await page.evaluate((path) => {
    const link = document.createElement("a");
    link.href = path;
    link.textContent = "Open temporary probe";
    document.body.appendChild(link);
    link.click();
  }, new URL(target).pathname + new URL(target).search);
  await navigation;
  const response = await page.evaluate(() => ({ status: document.readyState }));
  await new Promise((resolve) => setTimeout(resolve, 15000));
  const pageState = await page.evaluate(() => ({
    href: location.href,
    search: location.search,
    referrer: document.referrer,
    status: document.querySelector("#gg-probe-status")?.textContent ?? null,
    scripts: Array.from(document.scripts).map((script) => script.src).filter(Boolean),
    resources: performance.getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("lzygaeg.pro/bc/")),
  }));
  console.log("GG_PROBE_CAPTURE_BEGIN");
  console.log(JSON.stringify({ target, pageStatus: response?.status(), pageState, captures }, null, 2));
  console.log("GG_PROBE_CAPTURE_END");
  if (!response?.ok()) process.exitCode = 1;
  if (captures.length === 0) process.exitCode = 2;
} finally {
  await browser.close();
}
