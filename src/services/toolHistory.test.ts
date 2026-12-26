import { describe, expect, it } from "vitest";
import { buildRecentToolResultContext } from "./toolHistory.js";

describe("buildRecentToolResultContext", () => {
  it("keeps only dish and order references in hidden model history", () => {
    const context = buildRecentToolResultContext([
      [
        {
          name: "search_restaurants",
          output: {
            restaurants: [
              {
                description: "Do not include this text.",
                sample_dishes: [
                  {
                    id: "D0001",
                    name: "Mysore Masala Dosa",
                    description: "Nor this text.",
                    price: 343,
                  },
                ],
              },
            ],
            confirmation_id: "confirm-123",
          },
        },
        {
          name: "place_order",
          output: {
            order: {
              id: "order-456",
              description: "And not this text.",
              items: [{ dish_id: "D0002", name: "Chettinad Chicken" }],
            },
          },
        },
      ],
    ]);

    expect(context).toBe(
      '[{"confirmation_id":"confirm-123"},{"dish_id":"D0001","name":"Mysore Masala Dosa"},{"order_id":"order-456"},{"dish_id":"D0002","name":"Chettinad Chicken"}]'
    );
    expect(context).not.toContain("description");
    expect(context).not.toContain("Do not include");
  });

  it("limits the compact history to the latest 30 references", () => {
    const calls = Array.from({ length: 35 }, (_, index) => {
      const id = `D${String(index + 1).padStart(4, "0")}`;
      return { output: { dish_id: id, name: `Dish ${index + 1}` } };
    });

    const context = buildRecentToolResultContext([calls]);
    const references = JSON.parse(context ?? "[]") as Array<{
      dish_id: string;
      name: string;
    }>;

    expect(references).toHaveLength(30);
    expect(references[0]).toEqual({ dish_id: "D0006", name: "Dish 6" });
    expect(references[29]).toEqual({ dish_id: "D0035", name: "Dish 35" });
  });
});
