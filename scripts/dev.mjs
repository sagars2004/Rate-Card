import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import { SMTPServer } from "smtp-server";
import { createModelHandler, readModelSettings } from "./model-router.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const creator = "http://localhost:8081";
const agency = "http://127.0.0.1:8080";
const serveModel = createModelHandler({ origins: [creator, agency] });
const inbox = resolve(root, ".local/inbox");
const inboxAddress = "creator@example.test";
const sender = "rate-card@example.test";
const starter = resolve(root, "vendor/agentify/scripts/serve_site.mjs");

await mkdir(inbox, { recursive: true });
execFileSync(process.execPath, [resolve(root, "scripts/build.mjs")], {
  stdio: "inherit",
  env: { ...process.env, RATE_CARD_CREATOR_ORIGIN: creator, RATE_CARD_AGENCY_ORIGIN: agency, RATE_CARD_FORM_ENDPOINT: "http://localhost:8788/request" },
});

const { validateBooking } = await import("../dist/creator/catalog.js");
const readData = async name => JSON.parse(await readFile(resolve(root, "dist/creator", name), "utf8"));
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["AUTH", "STARTTLS"],
  size: 32768,
  onRcptTo(address, _session, callback) {
    callback(address.address === inboxAddress ? null : new Error("Unknown demo mailbox"));
  },
  onData(stream, _session, callback) {
    const chunks = [];
    stream.on("data", chunk => chunks.push(chunk));
    stream.once("error", callback);
    stream.once("end", async () => {
      try {
        if (stream.sizeExceeded) throw new Error("Message too large");
        await writeFile(resolve(inbox, `${Date.now()}-${randomUUID()}.eml`), Buffer.concat(chunks), { flag: "wx" });
        callback(null, "Stored in demo inbox");
      } catch (error) {
        callback(error);
      }
    });
  },
});
const transport = nodemailer.createTransport({ host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true });

function respond(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

function emailBody(request) {
  const data = request.campaign;
  return [
    `Company: ${data.company}`,
    `Product: ${data.product}`,
    `UGC videos: ${data.quantity}`,
    `Paid ad usage: ${data.usageDays} days`,
    `Budget: USD ${data.budget}`,
    `Deadline: ${data.deadline}`,
    `Requested slot: ${request.slotLabel}`,
    `Public estimate: ${request.quote.range.replace("–", "-")}`,
    `Contact email: ${request.email}`,
    "Status: requested; pending creator approval.",
  ].join("\n");
}

const messageFilename = /^\d+-[a-f0-9-]{36}\.eml$/;
const http = createServer(async (req, res) => {
  const path = req.url;
  try {
    if (path === "/nim/v1/chat/completions") return await serveModel(req, res);
    if (path === "/request" && req.headers.origin === creator) {
      res.setHeader("Access-Control-Allow-Origin", creator);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "POST");
        return respond(res, 204, "");
      }
      if (req.method === "POST" && req.headers["content-type"] === "application/json") {
        let payload = "";
        for await (const chunk of req) {
          payload += chunk;
          if (payload.length > 4096) {
            respond(res, 413, "Brief too large");
            return;
          }
        }
        let values;
        try {
          values = JSON.parse(payload);
          if (!values || Array.isArray(values) || typeof values !== "object") throw new Error();
        } catch {
          return respond(res, 400, "Invalid brief");
        }
        const booking = validateBooking(values, await readData("profile.json"), await readData("availability.json"));
        if (!booking.ok) return respond(res, 400, booking.reason);
        const sent = await transport.sendMail({
          from: sender, to: inboxAddress, subject: "Rate Card demo booking request", text: emailBody(booking),
        });
        if (!sent.accepted.includes(inboxAddress)) throw new Error("SMTP did not accept the booking.");
        return respond(res, 202, "Accepted by demo mailbox");
      }
    }
    if (path === "/inbox" && req.method === "GET") {
      const files = (await readdir(inbox)).filter(name => messageFilename.test(name)).sort().reverse();
      const list = files.map(name => `<li><a href="/inbox/${name}">Booking request · ${new Date(Number(name.split("-")[0])).toISOString()}</a></li>`).join("");
      return respond(res, 200, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Rate Card test inbox</title><h1>Rate Card test inbox</h1><p>Mail delivered over SMTP to creator@example.test</p>${list ? `<ul>${list}</ul>` : "<p>No requests received.</p>"}</html>`, "text/html; charset=utf-8");
    }
    const filename = path?.slice("/inbox/".length);
    if (req.method === "GET" && path?.startsWith("/inbox/") && messageFilename.test(filename)) {
      const message = await readFile(resolve(inbox, filename), "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      return respond(res, message === null ? 404 : 200, message ?? "Message not found");
    }
    return respond(res, 404, "Not found");
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    console.error("Local delivery failed:", error.code || error.name);
    return respond(res, 502, "Local delivery failed");
  }
});

await once(smtp.listen(1025, "127.0.0.1"), "listening");
http.listen(8788, "127.0.0.1");
await once(http, "listening");

const children = [["agency", "8080", "127.0.0.1"], ["creator", "8081", "localhost"]].map(([site, port, hostname]) => (
  spawn(process.execPath, [starter, resolve(root, "dist", site), "--port", port, "--open-as", hostname],
    { stdio: "inherit" })
));
function stop() {
  for (const child of children) child.kill();
  http.closeAllConnections();
  http.close();
  smtp.close();
  transport.close();
}
for (const child of children) child.on("exit", code => { if (code) process.exitCode = code; stop(); });
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
console.log("Demo SMTP inbox: http://localhost:8788/inbox");
const providers = await readModelSettings();
console.log(providers.length ? `Model routing: ${providers.map(({ id, model }) => `${id} (${model})`).join(" → ")}` : "Managed inference is inactive. Set OTARI_API_KEY or NVIDIA_API_KEY in .env.");
