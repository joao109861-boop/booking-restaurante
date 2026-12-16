import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Obtém detalhes completos de um restaurante pelo slug: horários de funcionamento, endereço, áreas, amenidades, recursos especiais, pulse e cardápio estruturado por categoria.",
  inputSchema: z.object({
    slug: z.string().min(1).describe("Slug único do restaurante."),
    context: z
      .enum(["reservation", "basic"])
      .optional()
      .describe(
        "Use 'reservation' para incluir descrições e tempo de preparo dos pratos.",
      ),
  }),
  async execute({ slug, context }) {
    const { getRestaurantDetails } = await import("../lib/booking-api");
    return await getRestaurantDetails(slug, {
      context: context ?? "reservation",
    });
  },
});
