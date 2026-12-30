import { readJson } from "./reads.js";
import { formatUsd } from "./brief.js";

const packages = document.querySelector("#packages");
try {
  const profile = await readJson("profile.json");
  document.querySelector("#niches").textContent = profile.niches.join(" · ");
  for (const offer of profile.packages) {
    const card = document.createElement("article");
    card.className = "surface";
    const title = document.createElement("strong");
    title.textContent = offer.label;
    const details = document.createElement("p");
    details.textContent = offer.details;
    const cost = document.createElement("p");
    cost.textContent = `${formatUsd(offer.minCents)}–${formatUsd(offer.maxCents)}`;
    card.append(title, details, cost);
    packages.append(card);
  }
  const usage = profile.paidUsage;
  document.querySelector("#terms").textContent = [
    `Paid ads for ${usage.days} days add ${usage.minPercent}–${usage.maxPercent}%`,
    ...profile.exclusions,
  ].join(" · ");
} catch {
  packages.textContent = "Could not load the demo media kit.";
}
