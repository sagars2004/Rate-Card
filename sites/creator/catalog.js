import { formatUsd, normalizeCampaign } from "./brief.js";

export function mediaKit(profile, baseUrl) {
  return { ...profile, bookingUrl: new URL("book.html", baseUrl).href };
}

export function estimatePrice(profile, quantity, usageDays) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 3 || ![0, profile.paidUsage.days].includes(usageDays)) {
    return { ok: false, reason: "Choose 1–3 videos and either organic use or 30 days of paid use." };
  }
  const pack = profile.packages.find(item => item.id === (quantity === 3 ? "three-video" : "single-video"));
  const multiplier = quantity === 3 ? 1 : quantity;
  const minFactor = usageDays ? 100 + profile.paidUsage.minPercent : 100;
  const maxFactor = usageDays ? 100 + profile.paidUsage.maxPercent : 100;
  const minCents = Math.round(pack.minCents * multiplier * minFactor / 100);
  const maxCents = Math.round(pack.maxCents * multiplier * maxFactor / 100);
  return {
    ok: true, package: pack.label, quantity, usageDays, minCents, maxCents,
    range: `${formatUsd(minCents)}–${formatUsd(maxCents)} USD`,
  };
}

export function openSlots(calendar, now = new Date()) {
  return {
    ...calendar,
    slots: calendar.slots.filter(slot => Date.parse(slot.start) > +now),
  };
}

export function slotLabel(slot, timeZone) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(new Date(slot.start));
}

export function validateBooking(values, profile, calendar) {
  const campaign = normalizeCampaign(values);
  if (!["company", "product", "quantity", "usageDays", "budget", "deadline"].every(key => Object.hasOwn(campaign, key))) {
    return { ok: false, reason: "Complete all campaign fields, including a valid budget and deadline." };
  }
  const slot = openSlots(calendar).slots.find(item => item.id === values.slot);
  if (!slot) return { ok: false, reason: "Choose a currently listed slot." };
  const email = typeof values.email === "string" && values.email.trim();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, reason: "Enter a valid contact email." };
  }
  const quote = estimatePrice(profile, campaign.quantity, campaign.usageDays);
  if (!quote.ok) return quote;
  return { ok: true, campaign, email, slot, slotLabel: slotLabel(slot, calendar.timezone), quote };
}
