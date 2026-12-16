import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Envia uma consulta assíncrona de disponibilidade/encaixe ao painel da Recepção do estabelecimento quando não houver mesa compatível no horário solicitado.",
  inputSchema: z.object({
    slug: z.string().min(1).describe("Slug único do restaurante."),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Data desejada (YYYY-MM-DD)."),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .describe("Horário desejado (HH:MM)."),
    party_size: z
      .number()
      .int()
      .min(1)
      .max(100)
      .describe("Quantidade total de pessoas."),
    customer_name: z.string().optional().describe("Nome do cliente (opcional)."),
    customer_phone: z.string().optional().describe("Telefone do cliente (opcional)."),
    notes: z
      .string()
      .max(500)
      .optional()
      .describe("Observações do pedido de encaixe (opcional)."),
  }),
  async execute(input) {
    const { createEstablishmentInquiry } = await import("../lib/booking-api");
    return await createEstablishmentInquiry(input);
  },
});
