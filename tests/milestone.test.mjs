import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { readModelSettings } from "../scripts/model-router.mjs";

const preview = process.env.RATE_CARD_TEST_HTTPS_PREVIEW === "1";
const previewOrigins = preview ? JSON.parse(await readFile(new URL("../.local/https-preview-origins.json", import.meta.url), "utf8")) : null;
const agency = previewOrigins?.agency || "http://127.0.0.1:8080";
const creator = previewOrigins?.creator || "http://localhost:8081";
const mailDir = new URL("../.local/inbox/", import.meta.url);
const bookingLinkText = "Review booking brief";
const peerRequest = "Can you quote 2 lifestyle UGC videos for Jan 22–31, 2027, 30 days of paid ads, USD 500 budget? Include fit and slots.";
const provider = "https://api.otari.ai";
const liveModels = preview || process.env.RATE_CARD_LIVE_MODELS === "1";
const modelBase = preview ? `${agency}/nim/v1` : "http://localhost:8788/nim/v1";
const cors = { "access-control-allow-origin": agency, "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };

function completion(delta, finish_reason) {
  return `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`;
}

async function testBrowser(browser, live = false) {
  const context = await browser.newContext();
  const state = { creatorRequests: [], results: {}, providerCalls: 0 };
  context.on("request", request => {
    if (new URL(request.url()).origin === creator) state.creatorRequests.push(request);
  });
  if (live) {
    state.modelResponses = [];
    context.on("response", response => {
      if (response.url() === `${modelBase}/chat/completions` && response.request().method() === "POST") {
        state.modelResponses.push({ status: response.status(), provider: response.headers()["x-rate-card-provider"] });
      }
    });
    if (preview) {
      const code = (await readFile(new URL("../.local/preview-access-code", import.meta.url), "utf8")).trim();
      const page = await context.newPage();
      page.setDefaultTimeout(45_000);
      for (const origin of [agency, creator]) {
        await page.goto(`${origin}/preview-access`, { waitUntil: "domcontentloaded" });
        const field = page.getByLabel("Preview access code");
        const screen = page.getByRole("button", { name: "Enter", exact: true });
        await field.or(screen).first().waitFor();
        if (await screen.isVisible()) await screen.click();
        await field.fill(code);
        await page.getByRole("button", { name: "Unlock preview" }).click();
        await page.waitForURL(`${origin}/`, { waitUntil: "commit" });
      }
      await page.close();
      state.creatorRequests.length = 0;
    }
    return { context, state };
  }
  await context.route(`${provider}/**`, async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (!request.url().endsWith("/chat/completions")) return route.fulfill({ status: 404, headers: cors, json: {} });

    const { tools, messages } = request.postDataJSON();
    const names = (tools || []).map(tool => tool.function.name);
    const results = messages.filter(message => message.role === "tool").map(message => message.content);
    const last = results.at(-1);
    const call = (name, args) => completion({
      tool_calls: [{ index: 0, id: `call_${++state.providerCalls}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    }, "tool_calls");
    const reply = text => completion({ content: text }, "stop");
    let body;
    if (names.includes("rate_card")) {
      if (!results.length) {
        body = call("rate_card", { request: peerRequest });
      } else if (results.length === 1) {
        state.results.peer = last;
        body = call("website_get_booking_link", last.includes("declined") ? {} : {
          company: "Fizz Theory", product: "Glow Soda", quantity: 2, usageDays: 30, budget: 500,
        });
      } else {
        const url = last.match(/https?:\/\/[^/"\s\\]+\/book\.html[^"\s\\]*/u)?.[0];
        assert.ok(url, `Expected booking URL from action: ${last}`);
        body = reply(`${state.results.peer.includes("declined") ? "The request was declined." : state.results.peer}\n\n[${bookingLinkText}](${url})`);
      }
    } else if (names.includes("brief_specialist")) {
      body = results.length ? reply(last) : call("brief_specialist", { request: peerRequest });
    } else if (names.includes("website_estimate_price")) {
      const reads = ["website_get_media_kit", "website_estimate_price", "website_get_open_slots"];
      if (results.length < reads.length) {
        const name = reads[results.length];
        body = call(name, name === "website_estimate_price" ? { quantity: 2, usageDays: 30 } : {});
      } else {
        state.results.reads = results;
        const quote = results[1].match(/\$\d+–\$\d+ USD/u)?.[0];
        assert.ok(quote, `Expected grounded quote from action: ${results[1]}`);
        body = reply(`Rate Card returned ${quote}. Select a published slot and provide a deadline and contact email.`);
      }
    } else {
      assert.fail(`Unexpected inference tool list: ${JSON.stringify(names)}`);
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", headers: cors, body });
  });
  await context.addInitScript(origin => {
    if (location.origin === origin) {
      sessionStorage.setItem("nsweb-byok-router", "https://api.otari.ai/api/v1");
      sessionStorage.setItem("nsweb-byok-tab-key", "scripted-test-key");
    }
  }, agency);
  return { context, state };
}

async function startBrief(context, live = false) {
  const page = await context.newPage();
  page.setDefaultTimeout(live || preview ? 95_000 : 7000);
  await page.goto(agency, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Use demo brief" }).click();
  await page.locator("#ns-send").click();
  const consent = page.locator(".ns-consent").filter({ hasText: "Rate Card" });
  await consent.waitFor({ timeout: preview ? 45_000 : undefined }).catch(async error => {
    const calls = await page.evaluate(() => Array.from(window.__nsweb?.trace.spans.values() || [])
      .filter(span => span.kind === "model_call")
      .map(({ status, finishReason, contentChars, toolCalls }) => ({ status, finishReason, contentChars, toolCalls })));
    throw new Error(`Model calls: ${JSON.stringify(calls)}\n${await page.locator("main").innerText()}`, { cause: error });
  });
  return { page, consent };
}

test("Allow runs the creator network and the reviewed booking reaches the SMTP inbox", { timeout: preview ? 300_000 : liveModels ? 200_000 : 35_000 }, async t => {
  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    executablePath: process.env.RATE_CARD_CHROME || (existsSync(chromePath) ? chromePath : undefined),
  });
  t.after(() => browser.close());

  await t.test("Decline performs no creator-origin fetch", { skip: preview }, async () => {
    const { context, state } = await testBrowser(browser);
    try {
      const { page, consent } = await startBrief(context);
      assert.equal(state.creatorRequests.length, 0);
      await consent.getByRole("button", { name: "Decline", exact: true }).click();
      await page.getByText("The request was declined.", { exact: false }).last().waitFor();
      assert.equal(state.creatorRequests.length, 0);
    } finally {
      await context.close();
    }
  });

  await t.test("Allow grounds an estimate, prefills the form, and sends once after review", async () => {
    const oldMail = new Set(await readdir(mailDir));
    const { context, state } = await testBrowser(browser, liveModels);
    if (liveModels) {
      const response = await context.request.get(`${agency}/agent-manifest.json`);
      const manifest = await response.json();
      assert.equal(manifest.llm_router.base_url, modelBase, "Start the preview with server-side inference enabled.");
    }
    const { page, consent } = await startBrief(context, liveModels);
    assert.equal(state.creatorRequests.length, 0);
    assert.match(await consent.innerText(), /500/);
    await consent.getByRole("button", { name: "Allow", exact: true }).click();
    const link = page.locator("#review-brief");
    await link.waitFor().catch(async error => {
      throw new Error(`Booking link missing. Model responses: ${JSON.stringify(state.modelResponses || "scripted")}.\n${await page.locator("#ns-msgs").innerText()}`, { cause: error });
    });
    const href = new URL(await link.getAttribute("href"));
    assert.equal(href.origin, creator);
    assert.equal(href.searchParams.get("product"), "Glow Soda");
    if (liveModels) {
      assert.ok(state.modelResponses.length >= 4, "Expected live model calls for buyer, creator and specialist.");
      assert.ok(state.modelResponses.every(({ status }) => status === 200));
      const providers = await readModelSettings();
      assert.ok(state.modelResponses.some(({ provider }) => provider === providers[0]?.id), "The primary configured provider never completed a request.");
      await page.locator("#ns-msgs").getByText(/390.*900/u).first().waitFor();
      const chat = await page.locator("#ns-msgs").innerText();
      assert.match(chat, /390/);
      assert.match(chat, /900/);
      const totals = {};
      for (const { provider } of state.modelResponses) totals[provider] = (totals[provider] || 0) + 1;
      t.diagnostic(`Live model responses: ${JSON.stringify(totals)}`);
    } else {
      assert.match(state.results.peer, /\$390–\$900 USD/u);
      assert.match(state.results.reads[2], /2027-01-22/);
    }
    assert.ok(state.creatorRequests.some(request => request.url().endsWith("/rate_card.network.json")));
    assert.ok(state.creatorRequests.some(request => request.url().endsWith("/bridge/action-bridge.html")));
    assert.ok(state.creatorRequests.some(request => request.url().endsWith("/profile.json")));
    for (const request of state.creatorRequests) {
      assert.equal(await request.headerValue("authorization"), null);
      assert.doesNotMatch(await request.headerValue("cookie") || "", /scripted-test-key/);
    }

    const newTab = context.waitForEvent("page");
    await link.click();
    const booking = await newTab;
    booking.setDefaultTimeout(preview ? 45_000 : 7000);
    await booking.getByText("Public estimate $390–$900 USD").waitFor();
    assert.equal(await booking.getByLabel("Company").inputValue(), "Fizz Theory");
    assert.equal(await booking.getByLabel("Product").inputValue(), "Glow Soda");
    assert.equal(await booking.getByLabel("Budget (USD)").inputValue(), "500");
    assert.equal(await booking.getByLabel("Contact email").inputValue(), "");
    await booking.getByLabel("Requested slot").selectOption("jan-22-am");
    await booking.getByLabel("Project deadline").fill("2027-01-31");
    const email = `glow-${randomUUID().slice(0, 8)}@example.test`;
    await booking.getByLabel("Contact email").fill(email);
    await booking.getByRole("button", { name: "Review request" }).click();
    await booking.getByRole("dialog").getByText("Glow Soda").waitFor();
    assert.deepEqual(new Set(await readdir(mailDir)), oldMail);
    await booking.getByRole("button", { name: "Send request", exact: true }).click();
    await booking.getByText("Request sent · pending creator approval").waitFor();
    const newMessages = (await readdir(mailDir)).filter(file => !oldMail.has(file));
    assert.equal(newMessages.length, 1);
    const message = await readFile(new URL(newMessages[0], mailDir), "utf8");
    assert.match(message, /To: creator@example.test/);
    assert.match(message, /Product: Glow Soda/);
    assert.match(message, /Public estimate: \$390-\$900 USD/);
    assert.ok(message.includes(email));
    assert.match(message, /pending creator approval/);
    t.diagnostic(`SMTP receipt: ${newMessages[0]}`);
    await context.close();
  });
});
