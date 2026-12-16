import { defineSchedule } from "eve/schedules";

export default defineSchedule({
  cron: "0 11 * * *",
  timezone: "America/Asuncion",
  content:
    "Carregue a skill `scheduled-availability-digest` e gere o boletim diário de disponibilidade para almoço (12:30) e jantar (20:00) da data atual (fuso America/Asuncion). Use `search-restaurants` e `check-availability` para listar restaurantes abertos, nível de movimento (pulse), destaques tranquilos com mesas disponíveis e alertas de alta demanda.",
});
