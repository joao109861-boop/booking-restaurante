import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Verifica o status e a resposta do estabelecimento para uma consulta de encaixe enviada anteriormente (accepted, suggested_alternative, declined ou pending).",
  inputSchema: z.object({
    inquiry_id: z
      .string()
      .min(1)
      .describe("ID da consulta de encaixe retornada por request-establishment-inquiry."),
  }),
  async execute({ inquiry_id }) {
    const { getEstablishmentInquiry } = await import("../lib/booking-api");
    return await getEstablishmentInquiry(inquiry_id);
  },
});
