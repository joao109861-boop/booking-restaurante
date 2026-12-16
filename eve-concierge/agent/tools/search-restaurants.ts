import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description:
    "Busca restaurantes publicados no Booking Restaurantes por nome, prato, cidade, bairro, culinária, nível de movimento (pulse) e disponibilidade aproximada para data/horário/pessoas.",
  inputSchema: z.object({
    q: z
      .string()
      .optional()
      .describe("Termo de busca: nome do restaurante, prato ou categoria."),
    city: z.string().optional().describe("Cidade para filtrar."),
    neighborhood: z.string().optional().describe("Bairro para filtrar."),
    cuisines: z
      .string()
      .optional()
      .describe("Slugs de culinárias separados por vírgula (ex.: italiana,japonesa)."),
    pulse: z
      .enum([
        "tranquilo",
        "moderado",
        "intenso",
        "alta_demanda",
        "available_tables",
        "open_now",
      ])
      .optional()
      .describe(
        "Filtro de movimento ou status operacional (tranquilo, moderado, intenso, alta_demanda, available_tables, open_now).",
      ),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("Data desejada no formato YYYY-MM-DD."),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional()
      .describe("Horário desejado no formato HH:MM."),
    guests: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Quantidade total de pessoas."),
    experience: z
      .enum([
        "romantico",
        "executivo",
        "familiar",
        "tranquilo",
        "agitado_social",
        "alta_gastronomia",
        "comemoracoes",
        "trabalho_remoto",
        "pet_friendly",
      ])
      .optional()
      .describe(
        "Experiência/ocasião desejada (MIRE): romantico, executivo, familiar, tranquilo, agitado_social, alta_gastronomia, comemoracoes, trabalho_remoto ou pet_friendly.",
      ),
    min_experience_score: z
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe("Pontuação mínima de adequação MIRE (0 a 100)."),
    lat: z
      .number()
      .optional()
      .describe("Latitude do cliente (opcional, ativa raio máximo de 50 km)."),
    lng: z
      .number()
      .optional()
      .describe("Longitude do cliente (opcional, ativa raio máximo de 50 km)."),
    radius_km: z
      .number()
      .positive()
      .max(50)
      .optional()
      .describe("Raio máximo de busca em km (padrão e limite de 50 km em buscas abertas)."),
  }),
  async execute(input) {
    const { searchRestaurants } = await import("../lib/booking-api");
    return await searchRestaurants(input);
  },
});
