import { chromium } from "playwright";
import assert from "node:assert/strict";
const b = await chromium.launch();
const url = process.env.TEST_URL || "http://localhost:3000";
try {
  const p = await b.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  p.setDefaultTimeout(12000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(url);
  const bounds = await p
    .locator(".spark polyline")
    .evaluateAll((nodes) => nodes.map((n) => n.getBBox().height));
  assert.ok(bounds.length >= 2 && bounds.every((h) => h <= 48));
  await p.waitForSelector(".plot canvas");
  assert.equal(await p.locator("html").getAttribute("dir"), "rtl");
  assert.equal(await p.locator(".card").count(), 3);
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 390);
  await p.locator(".card").nth(1).click();
  await p.waitForSelector('.frames .active:text("1D")');
  await p.locator(".card").first().click();
  await p.getByLabel("Chart type").click();
  await p.locator(".popover button").nth(1).click();
  await p.getByLabel("Fullscreen").click();
  await p.waitForSelector(".full");
  await p.getByLabel("Fullscreen").click();
  await p.locator("nav button").last().click();
  await p.locator(".item").nth(1).click();
  const values = ["10000", "1", "100", "97", "0.1", "1", "0.1", "0.1"];
  for (const [i, value] of values.entries())
    await p.locator("aside input").nth(i).fill(value);
  await p.locator(".primary").click();
  assert.match(await p.innerText("aside"), /99.82/);
  await p.getByLabel("Close").click();
  await p.locator(".actions button").last().click();
  await p.waitForSelector("html[dir=ltr]");
  await p.setViewportSize({ width: 1366, height: 850 });
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 1366);
  await p.getByLabel("Settings").click();
  await p.locator("aside .item").first().click();
  await p.waitForSelector(".app.light");
  await p.reload();
  await p.waitForSelector("html[dir=ltr] .app.light");
  assert.deepEqual(errors, []);
  console.log(
    "browser: rtl, chart modes, instruments, fullscreen, sizing, desktop, persistence PASS",
  );
  const a = p.request,
    other = (await b.newContext()).request;
  let r = await a.post(url + "/api/backtests", {
    data: { asset: "BTC", frame: 60, cost: 10 },
  });
  assert.equal(r.status(), 200);
  console.log("backtest trades:", (await r.json()).trades.length);
  assert.equal((await (await a.get(url + "/api/backtests")).json()).length, 1);
  assert.deepEqual(await (await other.get(url + "/api/backtests")).json(), []);
  assert.equal(
    (
      await a.post(url + "/api/backtests", {
        data: { asset: "BTC", frame: 60, cost: 0 },
      })
    ).status(),
    422,
  );
  console.log("backtest session isolation PASS");
  assert.deepEqual(await (await a.get(url + "/api/paper")).json(), []);
  const payload = { side: "BUY", qty: "0.0001", previous: null };
  r = await a.post(url + "/api/paper", { data: payload });
  if (r.ok()) {
    const [row] = await r.json();
    assert.equal(row.fill.side, "BUY");
    assert.equal(
      (await a.post(url + "/api/paper", { data: payload })).status(),
      422,
    );
    assert.deepEqual(await (await other.get(url + "/api/paper")).json(), []);
    console.log("paper isolation and duplicate protection PASS");
    const sell = await a.post(url + "/api/paper", {
      data: { ...payload, side: "SELL", previous: row.id },
    });
    console.log("manual close", sell.status());
    if (sell.ok()) assert.equal((await sell.json())[0].fill.side, "SELL");
  } else {
    assert.equal(r.status(), 422);
    console.log("paper fill blocked by eligibility");
  }
} finally {
  await b.close();
}
