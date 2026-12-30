import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { createModelHandler, managedModel, nvidiaDefault, otariDefault } from "../scripts/model-router.mjs";

const origin = "http://127.0.0.1:8080";
const otari = { id: "otari", endpoint: "https://api.otari.ai/api/v1/chat/completions", key: "synthetic-otari-key", model: otariDefault };
const nvidia = { id: "nvidia", endpoint: "https://integrate.api.nvidia.com/v1/chat/completions", key: "synthetic-nvidia-key", model: nvidiaDefault };
const tool = { type: "function", function: { name: "get_booking_link", parameters: { type: "object" } } };
const body = { model: managedModel, messages: [{ role: "user", content: "Find booking options." }], tools: [tool] };

async function post(options = {}) {
  const handler = createModelHandler({ origins: [origin], loadSettings: () => options.providers || [otari, nvidia] });
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(options.body || body))]), {
    method: "POST",
    headers: { origin: options.origin || origin, host: "localhost:8788", "content-type": "application/json" },
  });
  const response = new PassThrough();
  const headers = {};
  response.setHeader = (name, value) => { headers[name] = value; };
  response.writeHead = (status, values) => {
    response.status = status;
    response.headersSent = true;
    Object.assign(headers, values);
  };
  const chunks = [];
  response.on("data", chunk => chunks.push(chunk));
  await handler(request, response);
  return { status: response.status, headers, text: Buffer.concat(chunks).toString() };
}

const completion = 'data: {"choices":[{"delta":{"content":"Ready"}}]}\n\ndata: [DONE]\n\n';
const eventStream = (body = completion) => new Response(body, { headers: { "Content-Type": "text/event-stream" } });

test("healthy Otari takes priority and only receives its own workspace key", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => eventStream());
  const result = await post();
  assert.equal(result.status, 200);
  assert.equal(result.headers["Access-Control-Allow-Origin"], origin);
  assert.equal(result.headers["X-Rate-Card-Provider"], "otari");
  assert.equal(result.text, completion);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, request] = fetch.mock.calls[0].arguments;
  assert.equal(url, otari.endpoint);
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.Authorization, `Bearer ${otari.key}`);
  assert.deepEqual(JSON.parse(request.body).tools, [tool]);
  assert.equal(JSON.parse(request.body).model, otari.model);
  assert.ok(!JSON.stringify(result).includes(otari.key));
});

test("Otari quota or an empty stream falls back to NVIDIA before sending output", async t => {
  for (const makeFailure of [
    () => new Response("Quota exhausted", { status: 429 }),
    () => eventStream('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: [DONE]\n\n'),
  ]) {
    const fetch = t.mock.method(globalThis, "fetch", async url => url === otari.endpoint ? makeFailure() : eventStream());
    const result = await post();
    assert.equal(result.headers["X-Rate-Card-Provider"], "nvidia");
    assert.equal(result.text, completion);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [otari.endpoint, nvidia.endpoint]);
    const request = fetch.mock.calls[1].arguments[1];
    assert.equal(request.headers.Authorization, `Bearer ${nvidia.key}`);
    assert.equal(JSON.parse(request.body).model, nvidia.model);
    assert.deepEqual(JSON.parse(request.body).chat_template_kwargs, { enable_thinking: false });
    fetch.mock.restore();
  }
});

test("a provider rejection of the request body is not sent to NVIDIA", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(`Rejected ${otari.key}`, { status: 400 }));
  const result = await post();
  assert.equal(result.status, 400);
  assert.equal(fetch.mock.callCount(), 1);
  assert.ok(!result.text.includes(otari.key));
});

test("foreign origins and unrelated model IDs never reach either provider", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => eventStream());
  assert.equal((await post({ origin: "https://example.com" })).status, 403);
  assert.equal((await post({ body: { ...body, model: "example/other-model" } })).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});
