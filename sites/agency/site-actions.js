import { campaignSchema, normalizeCampaign } from "./brief.js";
import { creatorOrigin } from "./config.js";

export function buildBookingLink(values = {}) {
  const url = new URL("/book.html", creatorOrigin);
  for (const [name, value] of Object.entries(normalizeCampaign(values))) url.searchParams.set(name, value);
  return url.href;
}

export function registerActions(actions) {
  actions.register({
    name: "get_booking_link",
    description: "Build the fixed Rate Card booking link with allowed campaign details as optional prefill. With empty arguments, returns the manual booking link. Changes nothing and sends nothing.",
    effect: "read",
    inputSchema: campaignSchema,
    execute: values => ({ bookingUrl: buildBookingLink(values) }),
  });
}
