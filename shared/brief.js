const textFields = { company: 100, product: 100 };
const numericFields = {
  quantity: { min: 1, max: 3 },
  usageDays: { min: 0, max: 30, allowed: [0, 30] },
  budget: { min: 1, max: 100000 },
};

export function normalizeCampaign(values) {
  const campaign = {};
  for (const [field, maxLength] of Object.entries(textFields)) {
    const value = values[field];
    if (typeof value === "string" && value.trim() && value.length <= maxLength && !/[\x00-\x1f\x7f]/.test(value)) {
      campaign[field] = value.trim();
    }
  }
  for (const [field, { min, max, allowed }] of Object.entries(numericFields)) {
    const raw = values[field];
    if (typeof raw !== "number" && (typeof raw !== "string" || !/^\d{1,6}$/.test(raw))) continue;
    const value = Number(raw);
    if (Number.isInteger(value) && value >= min && value <= max && (!allowed || allowed.includes(value))) {
      campaign[field] = value;
    }
  }
  const deadline = values.deadline;
  if (typeof deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(deadline)) {
    const date = new Date(deadline);
    if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === deadline) campaign.deadline = deadline;
  }
  return campaign;
}

export const campaignSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    company: { type: "string", maxLength: 100, description: "Company or agency name, only if supplied" },
    product: { type: "string", maxLength: 100, description: "Product or campaign name, only if supplied" },
    quantity: { type: "integer", minimum: 1, maximum: 3, description: "Number of short UGC videos" },
    usageDays: { type: "integer", enum: [0, 30], description: "Paid ad usage, 0 or 30 days" },
    budget: { type: "integer", minimum: 1, maximum: 100000, description: "Campaign budget in whole US dollars" },
    deadline: { type: "string", description: "Exact deadline (YYYY-MM-DD), only if supplied" },
  },
};

export const formatUsd = cents => new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: cents % 100 ? 2 : 0,
}).format(cents / 100);
