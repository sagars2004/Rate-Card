import { estimatePrice, openSlots, slotLabel, validateBooking } from "./catalog.js";
import { formatUsd, normalizeCampaign } from "./brief.js";
import { formEndpoint } from "./config.js";
import { readJson } from "./reads.js";

const form = document.querySelector("#booking");
const estimate = document.querySelector("#estimate");
const status = document.querySelector("#booking-status");
const dialog = document.querySelector("#review-dialog");
const submit = document.querySelector("#review");
const send = document.querySelector("#send");
const edit = document.querySelector("#edit");
const previewAccess = document.querySelector('a[href="/preview-access"]');
if (previewAccess) previewAccess.search = new URLSearchParams({ next: location.pathname + location.search });
let profile;
let calendar;
let reviewed;

for (const [name, value] of Object.entries(normalizeCampaign(Object.fromEntries(new URL(location.href).searchParams)))) {
  form.elements.namedItem(name).value = value;
}

function populateSlots() {
  const available = openSlots(calendar);
  const slotField = form.elements.namedItem("slot");
  const selected = slotField.value;
  slotField.replaceChildren(new Option("Choose a slot", ""), ...available.slots.map(slot => (
    new Option(slotLabel(slot, available.timezone), slot.id)
  )));
  if (available.slots.some(slot => slot.id === selected)) slotField.value = selected;
  submit.disabled = !available.slots.length;
  document.querySelector("#availability-note").textContent = `Published ${calendar.updated} · Pacific time`;
}

function updateEstimate() {
  if (!profile) return;
  const quote = estimatePrice(profile, Number(form.elements.quantity.value), Number(form.elements.usageDays.value));
  estimate.textContent = quote.ok ? `Public estimate ${quote.range}` : "";
}

form.addEventListener("input", updateEstimate);
form.addEventListener("submit", event => {
  event.preventDefault();
  if (!profile || !calendar) return;
  const values = Object.fromEntries(new FormData(form));
  const request = validateBooking(values, profile, calendar);
  if (!request.ok) {
    status.textContent = request.reason;
    return;
  }
  reviewed = { values, request };
  const fields = {
    Company: request.campaign.company,
    Product: request.campaign.product,
    Videos: request.campaign.quantity,
    Usage: request.campaign.usageDays ? `${request.campaign.usageDays} days of paid ads` : "Organic only",
    Budget: formatUsd(request.campaign.budget * 100),
    Deadline: request.campaign.deadline,
    Slot: request.slotLabel,
    "Public estimate": request.quote.range,
    "Contact email": request.email,
  };
  const summary = document.querySelector("#summary");
  summary.replaceChildren();
  for (const [title, value] of Object.entries(fields)) {
    const label = document.createElement("dt");
    const text = document.createElement("dd");
    label.textContent = title;
    text.textContent = value;
    summary.append(label, text);
  }
  status.textContent = "";
  dialog.showModal();
});

edit.addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", event => { if (send.disabled) event.preventDefault(); });

send.addEventListener("click", async () => {
  if (send.disabled || !reviewed) return;
  send.disabled = true;
  edit.disabled = true;
  try {
    [profile, calendar] = await Promise.all([readJson("profile.json"), readJson("availability.json")]);
    const request = validateBooking(reviewed.values, profile, calendar);
    if (!request.ok || request.slot.start !== reviewed.request.slot.start || request.quote.range !== reviewed.request.quote.range) {
      populateSlots();
      updateEstimate();
      status.textContent = "Your quote or slot has changed. Review your request again.";
      return;
    }
    const delivery = await fetch(formEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...request.campaign, slot: request.slot.id, requestedSlot: request.slotLabel, email: request.email, publicEstimate: request.quote.range }),
      signal: AbortSignal.timeout(15000),
    });
    if (!delivery.ok) throw new Error("Form service did not accept the request.");
    form.hidden = true;
    status.textContent = "Request sent · pending creator approval";
  } catch {
    status.textContent = "Could not confirm delivery. Your brief is still here.";
  } finally {
    dialog.close();
    send.disabled = false;
    edit.disabled = false;
  }
});

try {
  [profile, calendar] = await Promise.all([readJson("profile.json"), readJson("availability.json")]);
  populateSlots();
  updateEstimate();
} catch {
  status.textContent = "Rates and availability could not load. Reload to try again.";
}
