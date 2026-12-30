import { creatorOrigin } from "./config.js";
import { buildBookingLink } from "./site-actions.js";

const demoRequest = "Ask Rate Card for 2 lifestyle beverage videos, Jan 22–31, 2027, 30 days of paid ads, $500 budget. Include fit and slots.";
const demoCampaign = { company: "Fizz Theory", product: "Glow Soda", quantity: 2, usageDays: 30, budget: 500 };
document.querySelector("#manual-booking").href = buildBookingLink();
const reviewLink = document.querySelector("#review-brief");
const sample = document.querySelector("#load-sample");
const app = document.querySelector("#agent-app");
const syncSample = () => { sample.disabled = !app.querySelector("#ns-input") || app.querySelector("#ns-input").disabled; };
new MutationObserver(syncSample).observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
syncSample();
sample.addEventListener("click", () => {
  const input = app.querySelector("#ns-input");
  if (!input || input.disabled) return;
  input.value = demoRequest;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
});

document.addEventListener("rate-card:assistant-ready", ({ detail: trace }) => {
  let useDemo = false;
  trace.addEventListener("event", ({ detail: event }) => {
    if (event.kind === "run" && event.phase === "start") {
      useDemo = event.input === demoRequest;
      reviewLink.hidden = true;
    }
    if (event.phase !== "end" || event.status !== "ok") return;
    const creatorAnswered = event.kind === "remote_call" && event.network === "rate_card" &&
      event.peerOrigin === new URL(creatorOrigin).host && Boolean(event.responsePreview?.trim());
    if (useDemo && creatorAnswered) {
      reviewLink.href = buildBookingLink(demoCampaign);
      reviewLink.hidden = false;
    } else if (!useDemo && event.kind === "tool" && event.tool === "website_get_booking_link" && event.resultPreview?.includes("bookingUrl")) {
      reviewLink.href = buildBookingLink(event.args);
      reviewLink.hidden = false;
    }
  });
});
