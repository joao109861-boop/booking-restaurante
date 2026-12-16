import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Consulta a disponibilidade real de mesas de um restaurante para data, horário e quantidade de pessoas. Se estiver lotado no horário pedido, teste também horários próximos (ex.: ±30min ou ±60min) para sugerir alternativas reais.",
  inputSchema: z.object({
    slug: z.string().min(1).describe("Slug único do restaurante."),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Data da reserva no formato YYYY-MM-DD."),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .describe("Horário desejado no formato HH:MM."),
    adults: z
      .number()
      .int()
      .min(1)
      .default(2)
      .describe("Quantidade de adultos."),
    children: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe("Quantidade de crianças."),
    babies: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe("Quantidade de bebês."),
    duration_min: z
      .number()
      .int()
      .min(30)
      .max(360)
      .default(90)
      .describe("Duração estimada da permanência em minutos (padrão 90)."),
  }),
  async execute(input) {
    const { checkReservationAvailability } = await import("../lib/booking-api");
    return await checkReservationAvailability(input);
  },
});
