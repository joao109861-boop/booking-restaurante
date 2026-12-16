import { defineSchedule } from "eve/schedules";

export default defineSchedule({
  cron: "0 17 * * *",
  timezone: "America/Asuncion",
  content:
    "Carregue a skill `scheduled-availability-digest` e gere o pulso pré-jantar da data atual (fuso America/Asuncion), verificando disponibilidade nos horários de 19:30 e 21:00 via `search-restaurants` e `check-availability`. Destaque restaurantes com mesas disponíveis em movimento tranquilo/moderado e alerte sobre locais em alta demanda.",
});
