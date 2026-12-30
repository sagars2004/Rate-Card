import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parseHocon } from "../vendor/agentify/runtime/hocon.js";
import { managedModel, modelBaseUrl, otariDefault, readModelSettings } from "./model-router.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const vendor = resolve(root, "vendor/agentify");
const check = process.argv.includes("--check");

function webUrl(value, originOnly = false) {
  const url = new URL(value);
  const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) ||
      url.username || url.password || url.hash || (originOnly && url.href !== url.origin + "/")) {
    throw new Error(`Invalid ${originOnly ? "origin" : "endpoint"} configuration`);
  }
  return originOnly ? url.origin : url.href;
}

const creatorOrigin = webUrl(process.env.RATE_CARD_CREATOR_ORIGIN || "http://localhost:8081", true);
const agencyOrigin = webUrl(process.env.RATE_CARD_AGENCY_ORIGIN || "http://127.0.0.1:8080", true);
const formEndpoint = webUrl(process.env.RATE_CARD_FORM_ENDPOINT || "http://localhost:8788/request");
const outputDirectory = resolve(root, process.env.RATE_CARD_OUTPUT_DIRECTORY || "dist");
const httpsPreview = process.env.RATE_CARD_HTTPS_PREVIEW === "1";
if (httpsPreview && (!creatorOrigin.startsWith("https:") || !agencyOrigin.startsWith("https:"))) {
  throw new Error("An HTTPS preview requires two HTTPS origins.");
}
// The development proxy lives on loopback; hosted bundles use their own provider configuration.
const local = creatorOrigin === "http://localhost:8081" && agencyOrigin === "http://127.0.0.1:8080";
const managedInference = (local || httpsPreview) && (await readModelSettings()).length > 0;
if (httpsPreview && !managedInference) throw new Error("Set OTARI_API_KEY or NVIDIA_API_KEY before launching the HTTPS previews.");
if (creatorOrigin === agencyOrigin || new URL(creatorOrigin).hostname === new URL(agencyOrigin).hostname) {
  throw new Error("Use separate hostnames for the agency and creator sites.");
}
if (new URL(creatorOrigin).protocol === "https:" && new URL(formEndpoint).protocol !== "https:") {
  throw new Error("Set an HTTPS form endpoint for an HTTPS creator site.");
}

const manifestTemplate = JSON.parse(await readFile(resolve(vendor, "templates/agent-manifest.json"), "utf8"));
const templateNetwork = await readFile(resolve(vendor, "templates/network.hocon"), "utf8");
const partnerRules = templateNetwork.match(/"partner_rules": """([\s\S]*?)"""/)[1]
  .replace("website_<read_action>", "website_get_booking_link");

function pagePolicy(connect, frames = "'none'") {
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self' blob:; connect-src ${connect}; frame-src ${frames}; object-src 'none'; base-uri 'none'; form-action 'self'`;
}

for (const site of [
  { folder: "creator", network: "rate_card", front: "front_desk", brand: "Rate Card", actions: ["get_media_kit", "get_open_slots", "estimate_price"] },
  { folder: "agency", network: "campaign_buyer", front: "campaign_buyer", brand: "Fizz Theory", actions: ["get_booking_link"] },
]) {
  const source = resolve(root, "sites", site.folder);
  const out = resolve(outputDirectory, site.folder);
  const network = resolve(out, `${site.network}.hocon`);
  const manifestPath = resolve(out, "agent-manifest.json");
  const isAgency = site.folder === "agency";
  const config = isAgency ? { creatorOrigin } : { agencyOrigin, formEndpoint };
  const modelOrigins = creatorOrigin.startsWith("http:") ? "https: http://localhost:* http://127.0.0.1:*" : "https:";
  const pages = [["index.html", pagePolicy(`'self' ${modelOrigins}${isAgency ? ` ${creatorOrigin}` : ""}`, isAgency ? creatorOrigin : "'none'")]];
  if (!isAgency) pages.push(["book.html", pagePolicy(`'self' ${new URL(formEndpoint).origin}`)]);
  const configSource = Object.entries(config).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};\n`).join("");
  const hocon = (await readFile(resolve(source, `${site.network}.hocon`), "utf8"))
    .replaceAll("__CREATOR_NETWORK__", `${creatorOrigin}/rate_card`)
    .replace("__MODEL__", managedInference ? managedModel : otariDefault)
    .replace("__PARTNER_RULES__", partnerRules);
  const manifest = structuredClone(manifestTemplate);
  manifest.brand = site.brand;
  manifest.networks = [{
    name: site.network, front_man: site.front, hocon: `./${site.network}.network.json`,
    description: isAgency ? "Ask Rate Card about a campaign." : "Ask about public rates and availability.",
    tags: ["ugc", "creator-booking"], sample_queries: parseHocon(hocon).metadata.sample_queries,
  }];
  manifest.theme.primary = "#375639";
  if (managedInference) {
    manifest.llm_router.base_url = httpsPreview ? `${isAgency ? agencyOrigin : creatorOrigin}/nim/v1` : modelBaseUrl;
    manifest.llm_router.publisher_funded = true;
  }
  manifest.actions.agentTools = site.actions;
  manifest.allowed_peers = isAgency ? [creatorOrigin] : [];
  if (isAgency) manifest.peer_policy.note = "Calls the creator site after the visitor agrees.";
  manifest.agent_mcp.protocol = "nsdeploy-agent-mcp/v1";
  manifest.agent_mcp.network = site.network;
  manifest.agent_mcp.front_man = site.front;
  manifest.linking.protocol = "nsdeploy-link/v1";
  manifest.linking.exports = [{
    network: site.network, front_man: site.front, aliases: [...new Set([site.network, site.front])], url: site.network,
  }];

  const inputs = [
    [network, hocon],
    [manifestPath, JSON.stringify(manifest, null, 2) + "\n"],
    [resolve(out, "links.json"), JSON.stringify({ version: 1, networks: { [site.network]: {} } }, null, 2) + "\n"],
    [resolve(out, "config.js"), configSource],
  ];
  for (const [page, policy] of pages) {
    let html = (await readFile(resolve(source, page), "utf8")).replace("<head>", `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">\n  <meta name="referrer" content="no-referrer">`);
    if (httpsPreview) {
      html = html.replace("<main>", `<main>\n    <p><a href="/preview-access">Unlock preview ${page === "book.html" ? "booking" : "assistant"}</a></p>`);
    }
    inputs.push([resolve(out, page), html]);
  }
  if (check) {
    for (const [filename, contents] of inputs) {
      if (await readFile(filename, "utf8") !== contents) throw new Error(`Rebuild stale file: ${filename}`);
    }
  } else {
    await mkdir(out, { recursive: true });
    await cp(source, out, { recursive: true, filter: file => !/\.(hocon|html)$/.test(file) });
    await cp(resolve(vendor, "runtime"), resolve(out, "runtime"), { recursive: true });
    await cp(resolve(vendor, "templates/assistant.css"), resolve(out, "assistant.css"));
    await cp(resolve(vendor, "LICENSE"), resolve(out, "RUNTIME-LICENSE"));
    for (const name of ["base.css", "brief.js", "assistant.js"]) await cp(resolve(root, "shared", name), resolve(out, name));
    for (const [filename, contents] of inputs) await writeFile(filename, contents);
    const paths = ["/agent-manifest.json", `/${site.network}.network.json`, "/links.json", "/agent-mcp.json", "/.well-known/nsdeploy.json", "/.well-known/nsdeploy-agent.json"];
    const headers = paths.map(path => `${path}\n  Access-Control-Allow-Origin: *\n`).join("\n");
    await writeFile(resolve(out, "_headers"), headers + "\n/runtime/sandbox-worker.js\n  Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'\n");
  }
  execFileSync(process.execPath, [resolve(vendor, "scripts/build_network.mjs"), network, "--manifest", manifestPath, ...(check ? ["--check"] : [])], { stdio: "inherit" });
}
