import { defineChannel, GET } from "eve/channels";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function statusBadgeColor(status: string): string {
  if (status === "CRITICO") return "#b91c1c";
  if (status === "ALERTA") return "#b45309";
  return "#0f766e";
}

function renderReportsHtml(
  reports: Awaited<
    ReturnType<typeof import("../lib/execution-report").listExecutionReports>
  >,
  reportsDir: string,
): string {
  const rows = reports.length
    ? reports
        .map(
          (r) => `
      <tr>
        <td><code>${escapeHtml(r.reportId)}</code></td>
        <td><span class="badge" style="background:${statusBadgeColor(r.status)}">${escapeHtml(r.status)}</span></td>
        <td>${escapeHtml(r.trigger)}</td>
        <td><code>${escapeHtml(r.outcome)}</code></td>
        <td>${escapeHtml(r.findingsCount)} achados / ${escapeHtml(r.recommendationsCount)} rec.</td>
        <td class="actions">
          <a class="btn" href="${escapeHtml(r.downloadMarkdownUrl)}">Baixar Relatório (.md)</a>
          <a class="btn btn-sec" href="${escapeHtml(r.downloadJsonUrl)}">Baixar JSON</a>
        </td>
      </tr>`,
        )
        .join("")
    : `<tr><td colspan="6" style="text-align:center;color:#555;padding:24px;">Nenhum relatório gerado ainda nesta pasta. Execute uma conversa ou schedule do agente primeiro.</td></tr>`;

  const isEphemeralServerless = Boolean(
    process.env.VERCEL && !process.env.AGENT_REPORTS_DIR,
  );
  const serverlessBanner = isEphemeralServerless
    ? `<div class="notice-box">Ambiente serverless (Vercel): a pasta temporária <code>/tmp</code> é efêmera por instância. Para downloads garantidos sem erro 404, baixe pelo botão <strong>⬇ Baixar relatório</strong> ou <strong>Relatórios</strong> dentro do chat (os relatórios são entregues diretamente no stream e salvos no navegador).</div>`
    : "";

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Relatórios de Diagnóstico — Booking Concierge</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#F7F3E9;color:#0F2A26;margin:0;padding:24px}
    .wrap{max-width:1080px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 4px 20px rgba(15,42,38,.08)}
    h1{margin:0 0 8px;font-size:1.5rem}
    .meta{color:#4b5563;font-size:.92rem;margin-bottom:20px}
    .notice-box{background:#fef3c7;border:1px solid #f59e0b;color:#78350f;border-radius:8px;padding:11px 14px;font-size:.88rem;line-height:1.45;margin-bottom:18px}
    .top-actions{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:20px}
    .btn{display:inline-block;padding:8px 14px;border-radius:8px;background:#0F2A26;color:#fff;text-decoration:none;font-weight:600;font-size:.86rem}
    .btn-accent{background:#E67E22}
    .btn-sec{background:#475569}
    .badge{display:inline-block;padding:3px 9px;border-radius:999px;color:#fff;font-size:.75rem;font-weight:700}
    table{width:100%;border-collapse:collapse;font-size:.9rem}
    th,td{padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:middle}
    th{background:#f8fafc;font-weight:700}
    .actions{display:flex;gap:8px;flex-wrap:wrap}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Relatórios de Diagnóstico — Booking Concierge</h1>
    <div class="meta">Pasta configurada: <code>${escapeHtml(reportsDir)}</code> · Total listado: <strong>${reports.length}</strong></div>
    ${serverlessBanner}
    <div class="top-actions">
      <a class="btn btn-accent" href="/eve/v1/reports/latest/download">⬇ Baixar Último Relatório (.md)</a>
      <a class="btn btn-sec" href="/eve/v1/reports/latest/download?format=json">⬇ Baixar Último (JSON)</a>
      <a class="btn" href="/eve/v1/reports?format=json">Ver API JSON</a>
    </div>
    <table>
      <thead>
        <tr>
          <th>ID do Relatório</th>
          <th>Status</th>
          <th>Origem</th>
          <th>Desfecho</th>
          <th>Diagnóstico</th>
          <th>Download</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</body>
</html>`;
}

export default defineChannel({
  routes: [
    GET("/eve/v1/reports", async (request) => {
      const url = new URL(request.url);
      const limitParam = Number(url.searchParams.get("limit") || "50");
      const limit = Number.isFinite(limitParam)
        ? Math.min(Math.max(1, limitParam), 100)
        : 50;
      const format = (url.searchParams.get("format") || "").toLowerCase();
      const accept = (request.headers.get("accept") || "").toLowerCase();
      const wantsHtml =
        format === "html" ||
        (format !== "json" && accept.includes("text/html"));

      const { listExecutionReports, resolveReportsDir } = await import(
        "../lib/execution-report"
      );
      const [reports, reportsDir] = await Promise.all([
        listExecutionReports(limit),
        resolveReportsDir(),
      ]);

      if (wantsHtml) {
        return new Response(renderReportsHtml(reports, reportsDir), {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }

      return Response.json(
        {
          reportsDir,
          total: reports.length,
          latestDownloadUrl: "/eve/v1/reports/latest/download",
          reports,
        },
        {
          status: 200,
          headers: { "cache-control": "no-store" },
        },
      );
    }),

    GET("/eve/v1/reports/:reportId/download", async (request, { params }) => {
      const reportId = String(params.reportId || "").trim();
      const url = new URL(request.url);
      const format =
        (url.searchParams.get("format") || "md").toLowerCase() === "json"
          ? "json"
          : "md";

      const {
        isValidReportId,
        readExecutionReport,
        readLatestExecutionReport,
      } = await import("../lib/execution-report");

      if (reportId === "latest") {
        const latestFile = await readLatestExecutionReport(format);
        if (!latestFile) {
          return Response.json(
            { error: "Nenhum relatório de execução disponível para download." },
            { status: 404 },
          );
        }
        return new Response(latestFile.content, {
          status: 200,
          headers: {
            "content-type": latestFile.contentType,
            "content-disposition": `attachment; filename="${latestFile.filename}"`,
            "cache-control": "no-store",
          },
        });
      }

      if (!isValidReportId(reportId)) {
        return Response.json(
          { error: "Identificador de relatório inválido." },
          { status: 400 },
        );
      }

      const file = await readExecutionReport(reportId, format);
      if (!file) {
        return Response.json(
          { error: `Relatório "${reportId}" não encontrado.` },
          { status: 404 },
        );
      }

      return new Response(file.content, {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "content-disposition": `attachment; filename="${file.filename}"`,
          "cache-control": "no-store",
        },
      });
    }),
  ],
});
