import { defineChannel, GET, HEAD } from "eve/channels";

const HOME_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Booking Concierge — Assistente de Reservas & Experiências</title>
  <link rel="stylesheet" href="/concierge-widget.css" />
  <style>
    :root {
      --forest: #0F2A26;
      --copper: #E67E22;
      --cream: #F7F3E9;
      --ink: #172421;
      --muted: #52635f;
      --line: rgba(15, 42, 38, 0.12);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--cream);
      color: var(--ink);
    }
    .topbar {
      background: var(--forest);
      color: #fff;
      padding: 16px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 800;
      font-size: 1.05rem;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
      font-size: 0.84rem;
      font-weight: 600;
    }
    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #22c55e;
    }
    main {
      max-width: 960px;
      margin: 0 auto;
      padding: 36px 24px 120px;
      display: grid;
      gap: 24px;
    }
    .hero {
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 18px;
      padding: 28px;
      box-shadow: 0 10px 30px rgba(15, 42, 38, 0.06);
      display: grid;
      gap: 14px;
    }
    .eyebrow {
      margin: 0;
      color: var(--copper);
      font-weight: 800;
      font-size: 0.78rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      font-size: clamp(1.6rem, 3vw, 2.15rem);
      color: var(--forest);
      line-height: 1.18;
    }
    .lead {
      margin: 0;
      color: var(--muted);
      line-height: 1.55;
      max-width: 68ch;
    }
    .actions {
      display: flex;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 6px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 11px 18px;
      border-radius: 10px;
      border: 0;
      font-weight: 700;
      font-size: 0.92rem;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-primary {
      background: var(--copper);
      color: #fff;
    }
    .btn-dark {
      background: var(--forest);
      color: #fff;
    }
    .btn-ghost {
      background: #eef3f1;
      color: var(--forest);
    }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 14px;
    }
    .card {
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 14px;
      padding: 18px;
      display: grid;
      gap: 6px;
    }
    .card h2 {
      margin: 0;
      font-size: 1rem;
      color: var(--forest);
    }
    .card p {
      margin: 0;
      font-size: 0.88rem;
      color: var(--muted);
      line-height: 1.48;
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">🍽 Booking Concierge IA</div>
    <div class="status-pill" id="healthBadge">
      <span class="status-dot" aria-hidden="true"></span>
      <span id="healthText">Verificando serviço...</span>
    </div>
  </header>

  <main>
    <section class="hero">
      <p class="eyebrow">ATENDIMENTO & RESERVAS INTELIGENTES</p>
      <h1>Converse com o Concierge no canto direito inferior</h1>
      <p class="lead">
        Busque restaurantes por experiência (<strong>MIRE</strong>), consulte pratos respeitando o bloqueio de preços,
        verifique mesas disponíveis em tempo real, envie consultas de encaixe para a recepção e baixe relatórios de diagnóstico de cada execução.
      </p>
      <div class="actions">
        <button type="button" class="btn btn-primary" id="btnOpenConcierge">💬 Abrir Chat Concierge</button>
        <a class="btn btn-dark" href="/eve/v1/reports?format=html">📊 Painel de Relatórios</a>
        <a class="btn btn-ghost" href="/eve/v1/reports/latest/download">⬇ Baixar Último Relatório (.md)</a>
        <a class="btn btn-ghost" href="https://restaurante-eight-kappa.vercel.app" target="_blank" rel="noopener noreferrer">🌐 Portal Booking Restaurantes</a>
      </div>
    </section>

    <section class="cards">
      <article class="card">
        <h2>Experiências (MIRE)</h2>
        <p>Recomendações para jantares românticos, executivos, tranquilos, familiares, trabalho remoto e pet friendly.</p>
      </article>
      <article class="card">
        <h2>Reservas & Encaixe</h2>
        <p>Checagem real de capacidade por data/horário e consulta direta ao painel da recepção quando lotado.</p>
      </article>
      <article class="card">
        <h2>Diagnóstico Automático</h2>
        <p>Cada turno gera um relatório auditável com status, ferramentas acionadas e recomendações para download.</p>
      </article>
    </section>
  </main>

  <script src="/concierge-widget.js" data-open-on-load="true" defer></script>
  <script>
    document.getElementById("btnOpenConcierge")?.addEventListener("click", () => {
      window.BookingConciergeWidget?.open?.();
    });
    fetch("/eve/v1/health")
      .then((r) => r.json())
      .then((data) => {
        const el = document.getElementById("healthText");
        if (el) el.textContent = data?.ok ? "Agente online e aceitando mensagens" : "Status indisponível";
      })
      .catch(() => {
        const el = document.getElementById("healthText");
        if (el) el.textContent = "Verificando conexão";
      });
  </script>
</body>
</html>
`;

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-cache",
};

export default defineChannel({
  routes: [
    GET("/", async () => new Response(HOME_HTML, { status: 200, headers: HTML_HEADERS })),
    HEAD("/", async () => new Response(null, { status: 200, headers: HTML_HEADERS })),
  ],
});
