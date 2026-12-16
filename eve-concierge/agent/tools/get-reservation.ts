import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Consulta os dados atualizados de uma reserva existente pelo seu ID: status, mesas alocadas, recursos especiais, pedidos antecipados e pagamento de sinal.",
  inputSchema: z.object({
    reservation_id: z
      .string()
      .min(1)
      .describe("ID único da reserva no Booking Restaurantes."),
  }),
  async execute({ reservation_id }) {
    const { getReservation } = await import("../lib/booking-api");
    return await getReservation(reservation_id);
  },
});
