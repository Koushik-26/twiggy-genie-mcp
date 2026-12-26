import type { ModelMessage } from "ai";

type ToolReference = {
  dish_id?: string;
  name?: string;
  confirmation_id?: string;
  order_id?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectReferences(
  value: unknown,
  references: ToolReference[],
  insideOrder = false
): void {
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, references, insideOrder);
    return;
  }
  if (!isRecord(value)) return;

  const dishId =
    typeof value.dish_id === "string"
      ? value.dish_id
      : typeof value.id === "string" && /^D\d+$/i.test(value.id)
        ? value.id
        : undefined;
  const reference: ToolReference = {};
  if (dishId) {
    reference.dish_id = dishId;
    if (typeof value.name === "string") reference.name = value.name;
  }
  if (typeof value.confirmation_id === "string") {
    reference.confirmation_id = value.confirmation_id;
  }
  if (typeof value.order_id === "string") {
    reference.order_id = value.order_id;
  } else if (insideOrder && !dishId && typeof value.id === "string") {
    reference.order_id = value.id;
  }
  if (Object.keys(reference).length > 0) references.push(reference);

  for (const [key, nested] of Object.entries(value)) {
    if (key === "description") continue;
    collectReferences(nested, references, key === "order" || key === "orders");
  }
}

export function buildRecentToolResultMessage(
  toolCallHistory: readonly unknown[]
): ModelMessage | null {
  const references: ToolReference[] = [];
  for (const historyEntry of toolCallHistory) {
    if (!Array.isArray(historyEntry)) continue;
    for (const call of historyEntry) {
      if (isRecord(call)) collectReferences(call.output, references);
    }
  }

  const recentReferences = references.slice(-30);
  if (recentReferences.length === 0) return null;
  return { role: "system", content: JSON.stringify(recentReferences) };
}
