import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseEnv } from "node:util";

export const modelBaseUrl = "http://localhost:8788/nim/v1";
export const managedModel = "rate-card/default";
export const nvidiaDefault = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const otariDefault = "alibaba/qwen3.8-flash";
const maxBodyBytes = 128 * 1024;

export async function readModelSettings() {
  const contents = await readFile(new URL("../.env", import.meta.url), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const env = parseEnv(contents);
  const read = name => (process.env[name] ?? env[name] ?? "").trim();
  const nvidiaKey = read("NVIDIA_API_KEY");
  const nvidiaModel = read("NVIDIA_NIM_MODEL") || nvidiaDefault;
  const otariKey = read("OTARI_API_KEY");
  const otariModel = read("OTARI_MODEL") || otariDefault;
  const otariHost = otariKey.startsWith("otk_v1_eu_") ? "eu.api.otari.ai" : "api.otari.ai";
  return [
    { id: "otari", model: otariModel, key: otariKey, endpoint: `https://${otariHost}/api/v1/chat/completions` },
    { id: "nvidia", model: nvidiaModel, key: nvidiaKey, endpoint: "https://integrate.api.nvidia.com/v1/chat/completions" },
  ].filter(provider => provider.key);
}

function canFallback(status) {
  return [402, 404, 408, 410, 429].includes(status) || status >= 500;
}

// Wait for actual model output before committing the HTTP response. An SSE
// prelude can be followed by an error or a stream with no content.
async function openCompletion(provider, input, requestSignal) {
  const firstOutput = new AbortController();
  const timer = setTimeout(() => firstOutput.abort(), 15_000);
  const signal = AbortSignal.any([requestSignal, firstOutput.signal]);
  let reader;
  let started = false;
  try {
    const response = await fetch(provider.endpoint, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${provider.key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        model: provider.model, messages: input.messages, stream: true, max_tokens: 1024, temperature: 0.2,
        ...(provider.id === "nvidia" && provider.model === nvidiaDefault ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        ...(input.tools?.length ? { tools: input.tools, tool_choice: "auto" } : {}),
      }),
    });
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
      await response.body?.cancel();
      return { status: response.ok ? 502 : response.status };
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    const prefix = [];
    let bytes = 0;
    let pending = "";
    while (bytes < 256 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      prefix.push(value);
      const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
      pending = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return { status: 502 };
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          continue;
        }
        if (event?.error) {
          const status = Number(event.error.status);
          return { status: Number.isInteger(status) && status >= 400 && status < 600 ? status : 400 };
        }
        if (event?.choices?.[0]?.finish_reason === "content_filter") return { status: 400 };
        const delta = event?.choices?.[0]?.delta;
        if (delta?.content || delta?.tool_calls?.length) {
          started = true;
          return { status: 200, body: Readable.from(continueCompletion(prefix, reader)) };
        }
      }
    }
    return { status: 502 };
  } catch {
    return { status: 502 };
  } finally {
    clearTimeout(timer);
    if (!started && reader) await reader.cancel().catch(() => {});
  }
}

async function* continueCompletion(prefix, reader) {
  try {
    yield* prefix;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createModelHandler({ origins, loadSettings = readModelSettings }) {
  let windowStart = Date.now();
  let calls = 0;

  return async function serveModel(req, res) {
    function reply(status, message) {
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(message);
    }

    if (!origins.includes(req.headers.origin) || req.headers.host !== new URL(modelBaseUrl).host) {
      return reply(403, "Inference is restricted to the local Rate Card sites.");
    }
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    res.setHeader("Access-Control-Expose-Headers", "X-Rate-Card-Provider");
    res.setHeader("Vary", "Origin");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      return reply(204, "");
    }
    if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0] !== "application/json") {
      return reply(405, "POST a JSON chat completion request.");
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxBodyBytes) {
        req.resume();
        return reply(413, "The model request is too large.");
      }
      chunks.push(chunk);
    }

    let input;
    try {
      input = JSON.parse(Buffer.concat(chunks));
    } catch {
      return reply(400, "Invalid chat JSON.");
    }
    if (!Array.isArray(input?.messages) || !input.messages.length || input.model !== managedModel ||
        (input.tools !== undefined && !Array.isArray(input.tools))) {
      return reply(400, "Use the configured Rate Card model and supply chat messages.");
    }

    const providers = await loadSettings();
    if (!providers.length) return reply(503, "Set OTARI_API_KEY or NVIDIA_API_KEY in the project's .env.");

    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      calls = 0;
    }
    if (calls >= 40) return reply(429, "The local model request limit was reached. Try again in a minute.");
    calls++;

    const disconnect = new AbortController();
    res.once("close", () => disconnect.abort());
    const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(40_000)]);
    for (const [index, provider] of providers.entries()) {
      const result = await openCompletion(provider, input, signal);
      if (signal.aborted || res.destroyed) {
        result.body?.destroy();
        if (!res.destroyed) reply(504, "The model request timed out.");
        return;
      }
      if (result.body) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Rate-Card-Provider": provider.id });
        // After output starts, keep the same provider even if the stream fails.
        await pipeline(result.body, res);
        return;
      }
      if (index + 1 === providers.length || !canFallback(result.status)) {
        const label = provider.id === "otari" ? "Otari" : "NVIDIA NIM";
        const status = result.status < 500 ? result.status : 502;
        return reply(status, `${label} could not complete the model request (HTTP ${result.status}).`);
      }
    }
  };
}
