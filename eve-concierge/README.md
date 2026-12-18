# Booking Concierge (`eve-concierge`)

Agente de IA durável construído com o framework **eve** da Vercel para atendimento de reservas, recomendações gastronômicas, dúvidas de cardápio e boletins agendados do **Booking Restaurantes**.

## Estrutura do Agente

- `agent/agent.ts`: configuração de modelo via Vercel AI Gateway (`openai/gpt-6-luna-fast`, `reasoning: "high"`).
- `agent/instructions.md`: instruções base do concierge em Português (Brasil).
- `agent/lib/booking-api.ts`: cliente HTTP tipado para a API pública e de reservas do Booking Restaurantes.
- `agent/tools/`:
  - `search-restaurants`: busca restaurantes publicados por texto, cidade, bairro, culinária, movimento (`pulse`) e disponibilidade.
  - `get-restaurant-details`: consulta horários, amenidades, áreas e cardápio estruturado.
  - `check-availability`: consulta mesas livres compatíveis com o grupo para data/horário.
  - `create-reservation`: registra reservas (ou gera link direto quando exigir autenticação do cliente).
  - `get-reservation`: consulta status, mesas e pagamento de sinal de uma reserva existente.
- `agent/skills/`:
  - `reservation-concierge`: roteiro de triagem, cardápio e horários alternativos.
  - `scheduled-availability-digest`: protocolo de geração dos boletins periódicos.
- `agent/schedules/`:
  - `daily-lunch-dinner-digest`: cron `0 11 * * *` (`America/Asuncion`) para panorama de almoço (`12:30`) e jantar (`20:00`).
  - `evening-reservation-pulse`: cron `0 17 * * *` (`America/Asuncion`) para pulso pré-jantar (`19:30` e `21:00`).
- `agent/hooks/execution-report.ts` + `agent/lib/execution-report.ts`: gera automaticamente um diagnóstico (`.md` e `.json`) com achados (`OK`, `ALERTA`, `CRITICO`) e recomendações de melhoria ao final de cada turno ou falha terminal.
- `agent/channels/reports.ts`: expõe rotas HTTP para listar e baixar os relatórios gerados.
- `agent/channels/eve.ts`: habilita acesso web (`none()` + `cors: true`) com rate limit de 20 msgs/min por chamador para o Chat Web.
- `public/index.html`, `public/concierge-widget.js`, `public/concierge-widget.css`: página inicial e widget flutuante no **canto direito inferior** para conversar com o Concierge (streaming NDJSON) e baixar diagnósticos.
- `docs/calibracao-20-perguntas.md`: questionário com 20 perguntas de calibração (incluindo 5 cenários provocativos de erro proposital).

## Relatórios Automáticos de Execução e Download

A cada execução do agente (conversa com usuário ou schedule), o hook `execution-report` grava automaticamente os arquivos `<reportId>.md` e `<reportId>.json` na pasta configurada em `AGENT_REPORTS_DIR` (por padrão `./reports`, criada automaticamente; você pode apontar para uma pasta sua no `.env`, por exemplo `AGENT_REPORTS_DIR=D:\MeusRelatorios\BookingConcierge`).

Com o servidor local (`eve dev` ou `eve start`) ou em produção, acesse:

- Painel HTML com lista e botões de download: `http://localhost:2000/eve/v1/reports?format=html`
- Lista em JSON: `http://localhost:2000/eve/v1/reports`
- Download direto do último relatório (`.md`): `http://localhost:2000/eve/v1/reports/latest/download`
- Download direto do último relatório (`.json`): `http://localhost:2000/eve/v1/reports/latest/download?format=json`
- Download por ID específico: `http://localhost:2000/eve/v1/reports/<reportId>/download`

## Desenvolvimento Local

1. Copie `.env.example` para `.env` e ajuste as variáveis conforme necessário:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Inspecione os recursos descobertos pelo framework:
   ```powershell
   npx eve info
   ```
3. Inicie o servidor de desenvolvimento e o REPL interativo no terminal:
   ```powershell
   npm exec -- eve dev
   ```
   Para testar um schedule em desenvolvimento (com `eve dev` rodando na porta `2000`):
   ```powershell
   Invoke-RestMethod -Method Post http://localhost:2000/eve/v1/dev/schedules/daily-lunch-dinner-digest
   Invoke-RestMethod -Method Post http://localhost:2000/eve/v1/dev/schedules/evening-reservation-pulse
   ```

## Testes e Build

```powershell
npm run typecheck
npm run build
npm test
```

## Deploy na Vercel

1. Crie ou vincule um projeto Vercel com **Root Directory** apontando para `eve-concierge`:
   ```powershell
   npx eve link
   ```
2. Configure `BOOKING_API_BASE_URL` (e, se aplicável, `BOOKING_AGENT_EMAIL` / `BOOKING_AGENT_PASSWORD`) nas variáveis de ambiente do projeto na Vercel. O acesso ao AI Gateway usa Vercel OIDC automaticamente em produção (ou `AI_GATEWAY_API_KEY`).
3. Antes de expor acesso público pelo navegador no endpoint `/eve/v1/*`, substitua `placeholderAuth()` em `agent/channels/eve.ts` pela política de autenticação adequada.
4. Faça o deploy:
   ```powershell
   npx eve deploy --yes
   ```
