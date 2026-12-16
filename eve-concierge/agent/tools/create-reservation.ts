import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Cria uma reserva no Booking Restaurantes. Quando a API exigir autenticação do cliente (requires_login: true), retorna o link direto pré-preenchido para o cliente confirmar em sua conta.",
  inputSchema: z.object({
    slug: z.string().min(1).describe("Slug único do restaurante."),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Data da reserva (YYYY-MM-DD)."),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .describe("Horário da reserva (HH:MM)."),
    adults: z.number().int().min(1).describe("Número de adultos."),
    children: z.number().int().min(0).default(0).describe("Número de crianças."),
    babies: z.number().int().min(0).default(0).describe("Número de bebês."),
    customer_name: z.string().min(2).describe("Nome completo do cliente."),
    customer_phone: z
      .string()
      .min(6)
      .describe("Telefone/WhatsApp do cliente com DDD/código do país."),
    customer_email: z
      .string()
      .email()
      .optional()
      .describe("E-mail do cliente (opcional)."),
    table_ids: z
      .array(z.string().min(1))
      .optional()
      .describe("IDs específicos das mesas desejadas (opcional)."),
    notes: z
      .string()
      .max(500)
      .optional()
      .describe("Observações especiais para o restaurante (opcional)."),
  }),
  async execute(input) {
    const { createReservation } = await import("../lib/booking-api");
    return await createReservation(input);
  },
});
