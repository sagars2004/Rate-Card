import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const state = resolve(root, ".local");
const output = resolve(state, "https-preview");
const devPorts = { agency: 8180, creator: 8181 };
const gatewayPorts = { agency: 8190, creator: 8191 };
const cookieName = "__Host-rate-card-preview";
const code = randomBytes(18).toString("base64url");
const session = randomBytes(24).toString("base64url");
const expires = Date.now() + 8 * 60 * 60 * 1000;
const upstreamApi = "http://localhost:8788";
const devOrigins = { agency: "http://127.0.0.1:8080", creator: "http://localhost:8081" };

function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw new Error("Expected an HTTPS preview origin.");
  return url.origin;
}

const origins = {
  agency: httpsOrigin(process.env.RATE_CARD_AGENCY_ORIGIN),
  creator: httpsOrigin(process.env.RATE_CARD_CREATOR_ORIGIN),
};
execFileSync(process.execPath, [resolve(root, "scripts/build.mjs")], {
  stdio: "inherit",
  env: {
    ...process.env, RATE_CARD_HTTPS_PREVIEW: "1", RATE_CARD_OUTPUT_DIRECTORY: output,
    RATE_CARD_FORM_ENDPOINT: origins.creator + "/request",
  },
});

const children = [];
const gateways = [];
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const gateway of gateways) {
    gateway.closeAllConnections();
    gateway.close();
  }
  for (const child of children) child.kill();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

function sameSecret(actual, expected) {
  const value = Buffer.from(actual || "");
  const secret = Buffer.from(expected);
  return value.length === secret.length && timingSafeEqual(value, secret);
}

function reply(response, status, body, headers = {}) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
  response.end(body);
}

async function readBody(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function getNext(value, origin) {
  try {
    const target = new URL(value || "/", origin);
    if (target.origin === origin && ["/", "/book.html"].includes(target.pathname)) return target.pathname + target.search;
  } catch {}
  return "/";
}

function accessPage(next) {
  const escaped = next.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Rate Card preview access</title><link rel="stylesheet" href="/base.css"></head><body><main><h1>Preview access</h1><form class="booking surface" method="post" action="/preview-access"><input type="hidden" name="next" value="${escaped}"><label>Preview access code<input name="code" type="password" required autocomplete="off" maxlength="64"></label><p><button type="submit">Unlock preview</button></p></form></main></body></html>`;
}

async function handleRequest(site, request, response) {
  const origin = origins[site];
  if (request.headers.host !== new URL(origin).host) return reply(response, 404, "Preview host not found.");
  const url = new URL(request.url, origin);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Robots-Tag", "noindex, nofollow");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");

  if (url.pathname === "/preview-access") {
    if (request.method === "GET") return reply(response, 200, accessPage(getNext(url.searchParams.get("next"), origin)), {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "same-origin",
    });
    if (request.method !== "POST" || request.headers.origin !== origin) return reply(response, 403, "Open preview access from this preview site.");
    if (Date.now() >= expires) return reply(response, 403, "Preview access expired.");
    const bytes = await readBody(request, 2048);
    if (!bytes) return reply(response, 413, "Preview access request is too large.");
    const fields = new URLSearchParams(bytes.toString());
    if (!sameSecret(fields.get("code"), code)) return reply(response, 403, "Incorrect preview access code.");
    return reply(response, 303, "", {
      Location: getNext(fields.get("next"), origin),
      "Set-Cookie": `${cookieName}=${session}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.max(0, Math.floor((expires - Date.now()) / 1000))}`,
    });
  }

  const isNim = url.pathname === "/nim/v1/chat/completions";
  const isBooking = site === "creator" && url.pathname === "/request";
  if (isNim || isBooking) {
    const token = request.headers.cookie?.split("; ").find(value => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
    if (request.method !== "POST" || request.headers.origin !== origin ||
        Date.now() >= expires || !sameSecret(token, session)) {
      return reply(response, 403, "Unlock preview access on this site first.");
    }
    if (request.headers["content-type"] !== "application/json") return reply(response, 415, "Expected JSON.");
    const body = await readBody(request, isNim ? 128 * 1024 : 4096);
    if (!body) return reply(response, 413, "Request is too large.");
    const backend = await fetch(upstreamApi + url.pathname, {
      method: "POST",
      headers: { Origin: devOrigins[site], "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(45_000),
    });
    const buffered = Buffer.from(await backend.arrayBuffer());
    // Quick Tunnels buffer requests and do not support SSE. The browser runtime
    // reads the same event frames from this completed byte response.
    const provider = backend.headers.get("X-Rate-Card-Provider");
    return reply(response, backend.status, buffered, {
      "Content-Type": backend.ok && isNim ? "application/octet-stream" : "text/plain; charset=utf-8",
      ...(provider ? { "X-Rate-Card-Provider": provider } : {}),
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") return reply(response, 405, "Method not allowed.");
  const backend = await fetch(`http://127.0.0.1:${devPorts[site]}${url.pathname}${url.search}`, { method: request.method });
  for (const name of ["content-type", "content-security-policy", "access-control-allow-origin"]) {
    const value = backend.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  if (site === "creator" && url.pathname === "/bridge/action-bridge.html") {
    response.setHeader("Content-Security-Policy", `frame-ancestors ${origins.agency}`);
  }
  const staticAsset = /\.(js|css)$/.test(url.pathname);
  if (backend.ok && staticAsset) response.setHeader("Cache-Control", "public, max-age=120");
  const compress = backend.ok && backend.body && staticAsset && /\bgzip\b/.test(request.headers["accept-encoding"] || "");
  if (compress) {
    response.setHeader("Content-Encoding", "gzip");
    response.setHeader("Vary", "Accept-Encoding");
  }
  response.writeHead(backend.status);
  if (compress) await pipeline(backend.body, createGzip(), response);
  else if (backend.body) await pipeline(backend.body, response);
  else response.end();
}

try {
  for (const site of ["agency", "creator"]) {
    const child = spawn(process.execPath, [
      resolve(root, "vendor/agentify/scripts/serve_site.mjs"), resolve(output, site), "--port", String(devPorts[site]),
    ], { stdio: "inherit" });
    child.on("exit", exitCode => { if (exitCode) process.exitCode = exitCode; shutdown(); });
    children.push(child);
    const gateway = createServer((request, response) => {
      handleRequest(site, request, response).catch(() => {
        if (!response.headersSent && !response.destroyed) reply(response, 502, "Preview backend could not complete the request.");
        else if (!response.destroyed) response.destroy();
      });
    });
    gateways.push(gateway);
    await once(gateway.listen(gatewayPorts[site], "127.0.0.1"), "listening");
  }
  await mkdir(state, { recursive: true });
  await writeFile(resolve(state, "preview-access-code"), code + "\n", { mode: 0o600 });
  await writeFile(resolve(state, "https-preview-origins.json"), JSON.stringify(origins) + "\n");
  console.log(`Agency preview: ${origins.agency}\nCreator preview: ${origins.creator}\nAccess code file: .local/preview-access-code`);
} catch (error) {
  shutdown();
  throw error;
}
