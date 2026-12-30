# Rate Card

A creator media kit and booking page that answers a separate agency site after the visitor gives consent. This repository contains the first milestone and the [implementation plan](IMPLEMENTATION_PLAN.md).

## Run locally

Use Node.js 22+ and run `npm ci`, then `npm run dev`. It builds both sites, starts the browser runtime previews, and starts a loopback SMTP inbox.

| Surface | URL |
| --- | --- |
| Fizz Theory agency | http://127.0.0.1:8080/ |
| Rate Card creator | http://localhost:8081/ |
| Booking form | http://localhost:8081/book.html |
| Test inbox | http://localhost:8788/inbox |

Use the hostnames shown above. The pinned runtime mirrors local model profiles in a host-scoped cookie, so these previews use separate hostnames.

The booking page works directly. Pick a published slot, enter a synthetic brief, review and send. The local service validates the booking and delivers a real SMTP message to the loopback inbox. Messages are stored as `.eml` files under `.local/inbox/`. The booking status remains pending creator approval.

### Live chat with Otari and NVIDIA NIM

In [Otari API keys](https://otari.ai/dashboard/keys), select the workspace that has your credits and create a workspace key with inference access. Add it as `OTARI_API_KEY` in the project’s `.env`. The default model is `alibaba/qwen3.8-flash`; set `OTARI_MODEL` to use another tool-capable model. The gateway selects the US or EU Otari endpoint from the key’s region. [Otari key documentation](https://github.com/mozilla-ai/otari/blob/main/docs/api-keys.md) · [Hosted model configuration](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/providers/otari.md#hosted-otari-otariai)

Keep `NVIDIA_API_KEY` for fallback. The default NVIDIA model is [`nvidia/nemotron-3.5-lightning-30b-a3b`](https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b), configurable via `NVIDIA_NIM_MODEL`. The proxy attempts Otari first when its key is available. A quota or availability failure before the first response content or tool call can fall back to NVIDIA. Once output starts, the request finishes on that provider. Both keys stay server-side. `.env` is ignored by Git and excluded from the site builds.

Run `npm run dev` to enable the server-side route. If it is already enabled, adding or replacing a key in `.env` applies on the next model request. The browser uses the managed alias `rate-card/default`; the response header `X-Rate-Card-Provider` identifies which upstream served it.

Open the agency page in a fresh tab or browser profile without a previously selected BYOK setup. Select **Use demo brief**, send it, then choose **Allow** on the Rate Card consent card. NVIDIA processes the brief and public data used to answer it. Enter contact details on the creator’s form.

With neither provider configured, you can bring your own tool-capable model under **AI model settings**. The manual booking path and local SMTP inbox are available either way.

## Verify the milestone

With the development server running, use a second terminal:

```sh
npm run check
node vendor/agentify/scripts/check_partner.mjs http://localhost:8081/rate_card --origin http://127.0.0.1:8080
npm test
```

The Chrome integration test uses a scripted model API response and exercises the real browser runtime, cross-origin requests, creator bridge, booking form, and SMTP inbox. It checks Allow and Decline, absence of model credentials in creator requests, a public **$390–$900 USD** estimate, and receipt of one email after explicit submission. It finds Google Chrome on macOS. Set `RATE_CARD_CHROME` to a different compatible Chromium executable if needed.

Run `npm run test:live` with the managed inference server to check the Allow path, booking handoff, and email delivery using live inference. The test reports the upstream provider counts and verifies that the primary configured provider completes at least one request. The Decline regression uses scripted inference to check the consent boundary.

## Temporary HTTPS previews

Keep `npm run dev` running with managed inference enabled. Forward two HTTPS preview hostnames to the local preview gateway ports. For example, with the [Tunnelmole CLI](https://tunnelmole.com/docs/) installed, run each of these in its own terminal and use the HTTPS address it prints:

```sh
tmole 8190
tmole 8191
```

Assign the returned URLs to `RATE_CARD_AGENCY_ORIGIN` and `RATE_CARD_CREATOR_ORIGIN`, then run `npm run preview:https`. The HTTPS build lives separately under `.local/https-preview/`. Use `.local/preview-access-code` to unlock chat on the agency site and request delivery on the creator site. The access code expires eight hours after the gateway starts. The agency loads public agent JSON and the creator bridge only after consent. The local SMTP inbox stays on loopback.

Run `npm run test:preview` to exercise the HTTPS previews with live inference on the Allow path. Keep the development server, preview gateway, and tunnel processes running while using the URLs. If the tunnel provider rotates the hostnames, restart the preview gateway with the new URLs.

## Configure a hosted preview

Build to `dist/creator` and `dist/agency` with separate HTTPS hostnames. Configure a form endpoint that accepts the page’s JSON POST, handles CORS for the creator origin, and returns success after accepting the request. Deploy the two output directories with their generated headers.

```sh
export RATE_CARD_CREATOR_ORIGIN=https://creator.example.com
export RATE_CARD_AGENCY_ORIGIN=https://agency.example.com
export RATE_CARD_FORM_ENDPOINT=https://forms.example.com/request
npm run build
npm run check
```

Hosts with support for `_headers` can use the included file. Other hosts need equivalent CORS headers for discovery JSON and the runtime’s worker CSP. Allow the agency to frame the creator’s `bridge/` paths. The generated pages include their own CSP. Run the partner check against the deployed creator network URL with the deployed agency origin.

The agency publishes `campaign_buyer` with a consented `rate_card` peer call and a local booking-link action. The creator publishes `rate_card`, with `front_desk` delegating to `brief_specialist`. It shares three reads with the configured agency origin: the media kit, public slot availability, and public price estimates. Pricing and dates live in `sites/creator/profile.json` and `sites/creator/availability.json`. Update the demo dates when they pass. The local SMTP service is for development. For public discovery after deployment, the project can be listed in the [upstream agentic websites directory](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md).

The browser runtime is copied unchanged from the [pinned Cognizant starter](vendor/agentify/UPSTREAM.md).
