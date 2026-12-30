import { estimatePrice, mediaKit, openSlots, slotLabel } from "./catalog.js";

const site = new URL("./", import.meta.url);

export async function readJson(name) {
  const response = await fetch(new URL(name, site), { cache: "no-cache" });
  if (!response.ok) throw new Error("Could not load public creator data.");
  return response.json();
}

const emptyInput = { type: "object", properties: {}, additionalProperties: false };

export const reads = [
  {
    name: "get_media_kit",
    description: "Read the demo creator's niches, public packages and exclusions, and booking page URL. Use this before assessing fit.",
    inputSchema: emptyInput,
    execute: async () => mediaKit(await readJson("profile.json"), site),
  },
  {
    name: "estimate_price",
    description: "Compute the public estimated USD range for 1–3 videos, with either 0 or 30 days of paid ad usage.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { quantity: { type: "integer", minimum: 1, maximum: 3 }, usageDays: { type: "integer", enum: [0, 30] } },
      required: ["quantity", "usageDays"],
    },
    execute: async ({ quantity, usageDays }) => estimatePrice(await readJson("profile.json"), quantity, usageDays),
  },
  {
    name: "get_open_slots",
    description: "Read currently published, requestable creator slots with dates, timezone and update date. A listed slot still needs creator approval.",
    inputSchema: emptyInput,
    execute: async () => {
      const calendar = openSlots(await readJson("availability.json"));
      return { ...calendar, slots: calendar.slots.map(slot => ({ ...slot, label: slotLabel(slot, calendar.timezone) })) };
    },
  },
];
