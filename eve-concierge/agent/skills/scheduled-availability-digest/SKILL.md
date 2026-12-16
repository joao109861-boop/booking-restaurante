---
description: Protocolo calibrado para execuções agendadas (cron) de boletim diário e monitoramento de movimento (pulse), respeitando raio de 50 km em buscas abertas e limite de 5 a 8 checagens detalhadas.
---

# Protocolo de Boletim Agendado de Disponibilidade (Calibrado Q13)

1. **Coleta de panorama geral**:
   - Chame `search-restaurants` sem filtros restritivos (e com `radius_km: 50` sempre que coordenadas de referência forem aplicadas em busca aberta).
   - Mapeie `name`, `slug`, `city`, `neighborhood`, `open_now`, `pulse` e principais índices MIRE (`experience_scores`).

2. **Checagem aprofundada dos top 5–8 restaurantes**:
   - Selecione os **top 5 a 8 restaurantes mais relevantes** (priorizando abertos ou em `alta_demanda`) e chame `check-availability` para os horários-chave do turno (`12:30` e `20:00` no boletim das 11h; `19:30` e `21:00` no pulso das 17h) com `adults: 2`, evitando excesso de chamadas (`HIGH_TOOL_CALL_COUNT`).

3. **Estrutura do boletim final**:
   - Resumo executivo (publicados, abertos, com mesas livres).
   - Alertas de Alta Demanda (`alta_demanda` / `intenso`).
   - Melhores opções com mesa livre (`tranquilo` / `moderado`) e `reservation_url`.
