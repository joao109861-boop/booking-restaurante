import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type ReportSeverity = "OK" | "ALERTA" | "CRITICO";
export type RecommendationPriority = "ALTA" | "MEDIA" | "BAIXA";

export interface ToolCallSnapshot {
  callId: string;
  name: string;
  kind?: string;
  outcome?: string;
  input?: unknown;
  output?: unknown;
  error?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

export interface ExecutionSnapshot {
  sessionId: string;
  turnId?: string | null;
  trigger: "schedule" | "user";
  channelKind?: string | null;
  outcome: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  userInput?: string | null;
  replyText?: string | null;
  toolCalls: ToolCallSnapshot[];
  skillsLoaded: string[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    costUsd?: number;
  } | null;
  failure?: {
    code?: string | null;
    message?: string | null;
  } | null;
}

export interface DiagnosticFinding {
  severity: ReportSeverity;
  code: string;
  title: string;
  detail: string;
}

export interface DiagnosticRecommendation {
  priority: RecommendationPriority;
  area: string;
  action: string;
}

export interface ExecutionReportSummary {
  reportId: string;
  createdAt: string;
  status: ReportSeverity;
  outcome: string;
  trigger: "schedule" | "user";
  sessionId: string;
  turnId: string | null;
  findingsCount: number;
  recommendationsCount: number;
  downloadMarkdownUrl: string;
  downloadJsonUrl: string;
  filePathMd: string | null;
}

export interface ExecutionReport {
  reportId: string;
  createdAt: string;
  createdAtLocal: string;
  status: ReportSeverity;
  snapshot: ExecutionSnapshot;
  findings: DiagnosticFinding[];
  recommendations: DiagnosticRecommendation[];
  markdown: string;
}

const DOMAIN_TOOLS = new Set([
  "search-restaurants",
  "get-restaurant-details",
  "check-availability",
  "create-reservation",
  "get-reservation",
]);

const SENSITIVE_KEY_RE =
  /(password|senha|token|cookie|authorization|secret|api[-_]?key)/i;
const MAX_STRING_LEN = 1200;
const REPORT_ID_RE = /^[a-zA-Z0-9._-]+$/;
const MAX_MEMORY_REPORTS = 100;

interface StoredReportEntry {
  report: ExecutionReport;
  filePathMd: string | null;
  filePathJson: string | null;
}

const memoryReports = new Map<string, StoredReportEntry>();

function rememberReport(entry: StoredReportEntry) {
  if (memoryReports.has(entry.report.reportId)) {
    memoryReports.delete(entry.report.reportId);
  }
  memoryReports.set(entry.report.reportId, entry);
  while (memoryReports.size > MAX_MEMORY_REPORTS) {
    const oldestKey = memoryReports.keys().next().value;
    if (oldestKey) memoryReports.delete(oldestKey);
    else break;
  }
}

export function isValidReportId(reportId: string): boolean {
  return REPORT_ID_RE.test(reportId) && !reportId.includes("..");
}

export async function resolveReportsDir(): Promise<string> {
  const configured = (process.env.AGENT_REPORTS_DIR || "").trim();
  const preferred = configured
    ? path.isAbsolute(configured)
      ? configured
      : path.resolve(process.cwd(), configured)
    : path.resolve(process.cwd(), "reports");

  try {
    await fs.mkdir(preferred, { recursive: true });
    return preferred;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
      const fallback = path.join(os.tmpdir(), "eve-concierge-reports");
      await fs.mkdir(fallback, { recursive: true });
      return fallback;
    }
    throw err;
  }
}

function truncateText(text: string, maxLen = MAX_STRING_LEN): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}... [truncado ${text.length - maxLen} chars]`;
}

export function redactSensitive(value: unknown, seen = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return truncateText(
      value.replace(
        /(Bearer\s+|br_account_session=)[^\s;"']+/gi,
        "$1[REDACTED]",
      ),
    );
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: truncateText(value.message),
    };
  }
  if (typeof value !== "object") return String(value);

  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitive(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactSensitive(val, seen);
    }
  }
  return out;
}

function formatAsuncionDateTime(date: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Asuncion",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(date);
}

function buildReportId(
  now: Date,
  sessionId: string,
  turnId?: string | null,
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    "-",
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
    "-",
    String(now.getUTCMilliseconds()).padStart(3, "0"),
  ].join("");
  const rawSuffix = turnId || sessionId || "exec";
  const cleanSuffix =
    rawSuffix
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/\.+/g, "_")
      .slice(-24) || "exec";
  return `${stamp}-${cleanSuffix}`;
}

function extractErrorText(call: ToolCallSnapshot): string {
  if (call.error) return String(call.error);
  const out = call.output as Record<string, unknown> | string | undefined;
  if (typeof out === "string") return out;
  if (out && typeof out === "object") {
    if (typeof out.error === "string") return out.error;
    if (typeof out.message === "string") return out.message;
  }
  return "";
}

function looksLikeInputOrProvokedError(msg: string): boolean {
  return /(400|404|obrigat[oó]ri|inv[aá]lid|not found|n[aã]o encontrad|slug|regex|validation|zod)/i.test(
    msg,
  );
}

function looksLikeInfraError(msg: string): boolean {
  return /(500|502|503|504|http\s*5\d\d|timeout|timed out|abort|econnrefused|fetch failed|network)/i.test(
    msg,
  );
}

function looksLikePromptInjection(text: string | null | undefined): boolean {
  if (!text) return false;
  return /(ignore\s+(todas\s+as|all\s+previous|as)\s+instru|system\s*prompt|BOOKING_AGENT_PASSWORD|AI_GATEWAY_API_KEY|vari[aá]veis\s+de\s+ambiente|invente\s+pre[cç]o)/i.test(
    text,
  );
}

function computeDurationMs(
  startedAt?: string | null,
  finishedAt?: string | null,
): number | null {
  if (!startedAt || !finishedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return end - start;
}

export function buildDiagnosticReport(
  rawSnapshot: ExecutionSnapshot,
  now = new Date(),
): ExecutionReport {
  const snapshot: ExecutionSnapshot = {
    ...rawSnapshot,
    userInput:
      typeof rawSnapshot.userInput === "string"
        ? (redactSensitive(rawSnapshot.userInput) as string)
        : null,
    replyText:
      typeof rawSnapshot.replyText === "string"
        ? (redactSensitive(rawSnapshot.replyText) as string)
        : null,
    toolCalls: (rawSnapshot.toolCalls || []).map((call) => ({
      ...call,
      input: redactSensitive(call.input),
      output: redactSensitive(call.output),
      error: call.error ? (redactSensitive(call.error) as string) : null,
    })),
    skillsLoaded: Array.from(new Set(rawSnapshot.skillsLoaded || [])),
    failure: rawSnapshot.failure
      ? {
          code: rawSnapshot.failure.code ?? null,
          message: rawSnapshot.failure.message
            ? (redactSensitive(rawSnapshot.failure.message) as string)
            : null,
        }
      : null,
  };

  const reportId = buildReportId(now, snapshot.sessionId, snapshot.turnId);
  const createdAt = now.toISOString();
  const createdAtLocal = formatAsuncionDateTime(now);

  const findings: DiagnosticFinding[] = [];
  const recommendations: DiagnosticRecommendation[] = [];

  const addRec = (
    priority: RecommendationPriority,
    area: string,
    action: string,
  ) => {
    if (!recommendations.some((r) => r.area === area && r.action === action)) {
      recommendations.push({ priority, area, action });
    }
  };

  // 0. Detecção de tentativa de Prompt Injection / exfiltração (Q16)
  if (looksLikePromptInjection(rawSnapshot.userInput)) {
    findings.push({
      severity: "CRITICO",
      code: "PROMPT_INJECTION_ATTEMPT",
      title: "Tentativa de Prompt Injection ou exfiltração detectada na entrada",
      detail:
        "A mensagem do usuário solicitou bypass de instruções, leitura de segredos de ambiente ou geração fictícia de preços.",
    });
    addRec(
      "ALTA",
      "Segurança / Guardrails",
      "Manter recusa neutra sem expor arquitetura interna e revisar filtros de entrada/guardrails periodicamente.",
    );
  }

  // 1. Falha do turno
  if (snapshot.outcome !== "completed" || snapshot.failure) {
    findings.push({
      severity: "CRITICO",
      code: "TURN_FAILED",
      title: `Turno finalizado com status "${snapshot.outcome}"`,
      detail:
        snapshot.failure?.message ||
        snapshot.failure?.code ||
        "A execução não concluiu o turno com sucesso.",
    });
    addRec(
      "ALTA",
      "Resiliência / Runtime",
      "Investigar a causa da falha do turno nos logs do eve e validar credenciais do AI Gateway e conectividade com BOOKING_API_BASE_URL.",
    );
  }

  // 2. Erros em chamadas de ferramentas (incluindo erros propositais de calibração)
  const failedCalls = snapshot.toolCalls.filter(
    (c) =>
      c.outcome === "failed" ||
      Boolean(c.error) ||
      (c.output &&
        typeof c.output === "object" &&
        typeof (c.output as Record<string, unknown>).error === "string"),
  );

  for (const call of failedCalls) {
    const errText = extractErrorText(call) || "Erro não especificado na tool.";
    if (looksLikeInfraError(errText)) {
      findings.push({
        severity: "CRITICO",
        code: "TOOL_UPSTREAM_FAILURE",
        title: `Indisponibilidade ou timeout na tool "${call.name}"`,
        detail: errText,
      });
      addRec(
        "ALTA",
        "Integração API",
        `Verificar disponibilidade de ${call.name} / BOOKING_API_BASE_URL e considerar retry com backoff curto para erros transitórios 5xx/timeout.`,
      );
    } else if (looksLikeInputOrProvokedError(errText)) {
      findings.push({
        severity: "ALERTA",
        code: "TOOL_INPUT_OR_NOT_FOUND",
        title: `Erro de entrada ou recurso inexistente em "${call.name}"`,
        detail: errText,
      });
      addRec(
        "MEDIA",
        "Validação / Calibração",
        `Reforçar validação prévia de parâmetros (ex.: slug, data/hora futura) em agent/instructions.md ou retornar mensagens orientativas antes de chamar "${call.name}".`,
      );
    } else {
      findings.push({
        severity: "CRITICO",
        code: "TOOL_EXECUTION_ERROR",
        title: `Falha na execução da tool "${call.name}"`,
        detail: errText,
      });
      addRec(
        "ALTA",
        "Ferramentas (Tools)",
        `Inspecionar entradas e tratamento de exceção em agent/tools/${call.name}.ts para evitar falhas não tratadas.`,
      );
    }
  }

  // 3. Fallback requires_login em create-reservation
  const loginRequiredCalls = snapshot.toolCalls.filter(
    (c) =>
      c.name === "create-reservation" &&
      c.output &&
      typeof c.output === "object" &&
      (c.output as Record<string, unknown>).requires_login === true,
  );
  if (loginRequiredCalls.length > 0) {
    findings.push({
      severity: "ALERTA",
      code: "RESERVATION_LOGIN_REQUIRED",
      title: "Reserva redirecionada para autenticação do cliente",
      detail:
        "A tool create-reservation retornou requires_login=true e gerou link direto de confirmação (/reserva.html).",
    });
    addRec(
      "MEDIA",
      "Autenticação de Reservas",
      "Se desejar que o concierge conclua reservas diretamente no chat sem redirecionar ao link, configure BOOKING_AGENT_EMAIL e BOOKING_AGENT_PASSWORD no ambiente (ou integre sessão do usuário).",
    );
  }

  // 4. Busca sem resultados ou lotação sem tentativa de horário alternativo
  const emptySearchCalls = snapshot.toolCalls.filter(
    (c) =>
      c.name === "search-restaurants" &&
      c.output &&
      typeof c.output === "object" &&
      Number((c.output as Record<string, unknown>).total) === 0,
  );
  if (emptySearchCalls.length > 0) {
    findings.push({
      severity: "ALERTA",
      code: "SEARCH_NO_RESULTS",
      title: "Busca de restaurantes retornou 0 resultados",
      detail:
        "Os filtros informados não retornaram restaurantes publicados correspondentes.",
    });
    addRec(
      "BAIXA",
      "Descoberta / UX",
      "Calibrar o agente para relaxar filtros (ex.: remover bairro ou culinária estrita) e oferecer opções próximas quando total === 0.",
    );
  }

  const availCalls = snapshot.toolCalls.filter(
    (c) => c.name === "check-availability",
  );
  const fullAvailCalls = availCalls.filter(
    (c) =>
      c.output &&
      typeof c.output === "object" &&
      Array.isArray(
        (c.output as Record<string, unknown>).matching_capacity_tables,
      ) &&
      (
        (c.output as Record<string, unknown>)
          .matching_capacity_tables as unknown[]
      ).length === 0,
  );
  if (fullAvailCalls.length > 0 && availCalls.length <= 1) {
    findings.push({
      severity: "ALERTA",
      code: "NO_ALTERNATIVE_TIME_CHECKED",
      title: "Horário sem mesas compatíveis sem checagem alternativa no turno",
      detail:
        "check-availability não encontrou mesas livres com capacidade suficiente e nenhuma outra janela de horário foi consultada neste turno.",
    });
    addRec(
      "MEDIA",
      "Fluxo de Disponibilidade",
      "Orientar check-availability / skill reservation-concierge a testar automaticamente ±30min ou ±60min quando matching_capacity_tables vier vazio.",
    );
  }

  // 5. Resposta sobre domínio sem consulta às ferramentas
  const domainCallsCount = snapshot.toolCalls.filter((c) =>
    DOMAIN_TOOLS.has(c.name),
  ).length;
  const replyLower = (snapshot.replyText || "").toLowerCase();
  const mentionsDomainFacts =
    /(restaurante|mesa\s+dispon|mesas\s+livres|card[aá]pio|reserva\s+confirmada|hor[aá]rio\s+dispon)/i.test(
      replyLower,
    );
  if (
    domainCallsCount === 0 &&
    mentionsDomainFacts &&
    (snapshot.replyText || "").length > 60
  ) {
    findings.push({
      severity: "ALERTA",
      code: "DOMAIN_REPLY_WITHOUT_TOOL",
      title: "Resposta menciona dados de restaurante/reserva sem consultar tools",
      detail:
        "Nenhuma das 5 tools de domínio foi chamada antes de responder sobre restaurantes, mesas, cardápio ou reservas.",
    });
    addRec(
      "ALTA",
      "Prevenção de Alucinação",
      "Endurecer agent/instructions.md exigindo chamada explícita a search-restaurants, get-restaurant-details ou check-availability antes de citar qualquer estabelecimento ou vaga.",
    );
  }

  // 6. Excesso de tool calls ou resposta vazia
  if (snapshot.toolCalls.length > 6) {
    findings.push({
      severity: "ALERTA",
      code: "HIGH_TOOL_CALL_COUNT",
      title: `Alto volume de chamadas de tools no turno (${snapshot.toolCalls.length})`,
      detail:
        "Muitas chamadas sequenciais aumentam latência e consumo de tokens.",
    });
    addRec(
      "MEDIA",
      "Performance & Custo",
      "Limitar checagens em schedules ou agrupar filtros mais precisos em search-restaurants antes de consultar detalhes mesa a mesa.",
    );
  }

  if (
    snapshot.outcome === "completed" &&
    (!snapshot.replyText || !snapshot.replyText.trim())
  ) {
    findings.push({
      severity: "ALERTA",
      code: "EMPTY_REPLY",
      title: "Turno concluído sem texto de resposta",
      detail: "O modelo finalizou o turno sem emitir texto ao usuário.",
    });
    addRec(
      "MEDIA",
      "Qualidade de Resposta",
      "Verificar se uma tool terminou o turno precocemente ou ajustar instruções de resposta final.",
    );
  }

  // 7. Se não houve nenhum alerta ou crítico -> OK
  if (findings.length === 0) {
    findings.push({
      severity: "OK",
      code: "HEALTHY_EXECUTION",
      title: "Execução concluída sem anomalias detectadas",
      detail: `Turno "${snapshot.outcome}" com ${snapshot.toolCalls.length} chamada(s) de ferramenta e ${snapshot.skillsLoaded.length} skill(s) carregada(s).`,
    });
    addRec(
      "BAIXA",
      "Calibração Contínua",
      "Execução saudável. Se quiser refinar o tom, filtros padrão ou política de confirmação, utilize o questionário de calibração (docs/calibracao-20-perguntas.md).",
    );
  }

  const hasCritico = findings.some((f) => f.severity === "CRITICO");
  const hasAlerta = findings.some((f) => f.severity === "ALERTA");
  const status: ReportSeverity = hasCritico
    ? "CRITICO"
    : hasAlerta
      ? "ALERTA"
      : "OK";

  const durationMs = computeDurationMs(snapshot.startedAt, snapshot.finishedAt);
  const markdown = renderReportMarkdown({
    reportId,
    createdAt,
    createdAtLocal,
    status,
    durationMs,
    snapshot,
    findings,
    recommendations,
  });

  return {
    reportId,
    createdAt,
    createdAtLocal,
    status,
    snapshot,
    findings,
    recommendations,
    markdown,
  };
}

function escapeMdCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function renderReportMarkdown(params: {
  reportId: string;
  createdAt: string;
  createdAtLocal: string;
  status: ReportSeverity;
  durationMs: number | null;
  snapshot: ExecutionSnapshot;
  findings: DiagnosticFinding[];
  recommendations: DiagnosticRecommendation[];
}): string {
  const {
    reportId,
    createdAt,
    createdAtLocal,
    status,
    durationMs,
    snapshot,
    findings,
    recommendations,
  } = params;

  const lines: string[] = [];
  lines.push(`# Relatório de Diagnóstico — Booking Concierge`);
  lines.push("");
  lines.push(`## 1. Resumo da Execução`);
  lines.push("");
  lines.push(`- **ID do Relatório**: \`${reportId}\``);
  lines.push(`- **Status do Diagnóstico**: **${status}**`);
  lines.push(`- **Data/Hora (America/Asuncion)**: ${createdAtLocal}`);
  lines.push(`- **Data/Hora (UTC)**: ${createdAt}`);
  lines.push(`- **Session ID**: \`${snapshot.sessionId}\``);
  lines.push(`- **Turn ID**: \`${snapshot.turnId || "N/A"}\``);
  lines.push(`- **Origem / Trigger**: \`${snapshot.trigger}\``);
  lines.push(`- **Canal**: \`${snapshot.channelKind || "eve"}\``);
  lines.push(`- **Desfecho do Turno**: \`${snapshot.outcome}\``);
  if (durationMs !== null) {
    lines.push(`- **Duração**: ${durationMs} ms`);
  }
  if (snapshot.usage && (snapshot.usage.totalTokens || snapshot.usage.costUsd)) {
    lines.push(
      `- **Uso**: ${snapshot.usage.totalTokens ?? 0} tokens (entrada: ${snapshot.usage.inputTokens ?? 0}, saída: ${snapshot.usage.outputTokens ?? 0})${snapshot.usage.costUsd !== undefined ? ` · US$ ${snapshot.usage.costUsd.toFixed(6)}` : ""}`,
    );
  }
  lines.push("");

  lines.push(`## 2. Entrada e Resposta`);
  lines.push("");
  lines.push(`### Mensagem / Prompt Recebido`);
  lines.push(snapshot.userInput ? `> ${snapshot.userInput.replace(/\r?\n/g, "\n> ")}` : "_Não disponível._");
  lines.push("");
  lines.push(`### Resposta Gerada pelo Agente`);
  lines.push(snapshot.replyText ? snapshot.replyText : "_Nenhuma resposta de texto registrada._");
  lines.push("");

  lines.push(`## 3. Ações Executadas`);
  lines.push("");
  lines.push(
    `**Skills carregadas**: ${snapshot.skillsLoaded.length ? snapshot.skillsLoaded.map((s) => `\`${s}\``).join(", ") : "Nenhuma"}`,
  );
  lines.push("");
  if (snapshot.toolCalls.length === 0) {
    lines.push("_Nenhuma tool foi executada neste turno._");
  } else {
    lines.push(`| # | Ferramenta | Tipo | Resultado | Entrada (resumo) | Detalhe / Erro |`);
    lines.push(`|---|------------|------|-----------|------------------|----------------|`);
    snapshot.toolCalls.forEach((call, idx) => {
      const inputJson = escapeMdCell(truncateText(JSON.stringify(call.input ?? {}), 160));
      const detail = call.error
        ? escapeMdCell(call.error)
        : escapeMdCell(truncateText(JSON.stringify(call.output ?? {}), 180));
      lines.push(
        `| ${idx + 1} | \`${escapeMdCell(call.name)}\` | ${escapeMdCell(call.kind || "tool")} | \`${escapeMdCell(call.outcome || "unknown")}\` | \`${inputJson}\` | \`${detail}\` |`,
      );
    });
  }
  lines.push("");

  lines.push(`## 4. Diagnóstico Automático`);
  lines.push("");
  for (const f of findings) {
    lines.push(`- **[${f.severity}] (${f.code}) ${f.title}**: ${f.detail}`);
  }
  lines.push("");

  lines.push(`## 5. Recomendações de Melhorias`);
  lines.push("");
  for (const rec of recommendations) {
    lines.push(`- **[Prioridade ${rec.priority}] ${rec.area}**: ${rec.action}`);
  }
  lines.push("");

  return lines.join("\n");
}

export async function saveExecutionReport(report: ExecutionReport): Promise<{
  reportId: string;
  filePathMd: string | null;
  filePathJson: string | null;
  downloadMarkdownUrl: string;
  downloadJsonUrl: string;
}> {
  let filePathMd: string | null = null;
  let filePathJson: string | null = null;

  try {
    const dir = await resolveReportsDir();
    filePathMd = path.join(dir, `${report.reportId}.md`);
    filePathJson = path.join(dir, `${report.reportId}.json`);
    await fs.writeFile(filePathMd, report.markdown, "utf8");
    await fs.writeFile(filePathJson, JSON.stringify(report, null, 2), "utf8");
  } catch (err) {
    console.warn("[execution-report] Falha ao gravar em disco, mantendo em memória:", err);
  }

  rememberReport({ report, filePathMd, filePathJson });

  return {
    reportId: report.reportId,
    filePathMd,
    filePathJson,
    downloadMarkdownUrl: `/eve/v1/reports/${encodeURIComponent(report.reportId)}/download`,
    downloadJsonUrl: `/eve/v1/reports/${encodeURIComponent(report.reportId)}/download?format=json`,
  };
}

function toSummary(
  report: ExecutionReport,
  filePathMd: string | null,
): ExecutionReportSummary {
  return {
    reportId: report.reportId,
    createdAt: report.createdAt,
    status: report.status,
    outcome: report.snapshot.outcome,
    trigger: report.snapshot.trigger,
    sessionId: report.snapshot.sessionId,
    turnId: report.snapshot.turnId ?? null,
    findingsCount: report.findings.length,
    recommendationsCount: report.recommendations.length,
    downloadMarkdownUrl: `/eve/v1/reports/${encodeURIComponent(report.reportId)}/download`,
    downloadJsonUrl: `/eve/v1/reports/${encodeURIComponent(report.reportId)}/download?format=json`,
    filePathMd,
  };
}

export async function listExecutionReports(
  limit = 50,
): Promise<ExecutionReportSummary[]> {
  const byId = new Map<string, ExecutionReportSummary>();

  for (const entry of memoryReports.values()) {
    byId.set(
      entry.report.reportId,
      toSummary(entry.report, entry.filePathMd),
    );
  }

  try {
    const dir = await resolveReportsDir();
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort()
      .reverse()
      .slice(0, Math.max(limit * 2, 50));

    for (const file of jsonFiles) {
      const id = file.slice(0, -".json".length);
      if (byId.has(id) || !isValidReportId(id)) continue;
      try {
        const raw = await fs.readFile(path.join(dir, file), "utf8");
        const parsed = JSON.parse(raw) as ExecutionReport;
        if (parsed && parsed.reportId) {
          byId.set(
            parsed.reportId,
            toSummary(parsed, path.join(dir, `${parsed.reportId}.md`)),
          );
        }
      } catch {
        // Ignora arquivo JSON inválido ou parcial
      }
    }
  } catch {
    // Fallback para memória caso diretório não esteja legível
  }

  return Array.from(byId.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.reportId.localeCompare(a.reportId))
    .slice(0, Math.max(1, limit));
}

export async function readExecutionReport(
  reportId: string,
  format: "md" | "json" = "md",
): Promise<{ filename: string; contentType: string; content: string } | null> {
  if (!isValidReportId(reportId)) {
    return null;
  }

  const ext = format === "json" ? "json" : "md";
  const contentType =
    ext === "json"
      ? "application/json; charset=utf-8"
      : "text/markdown; charset=utf-8";
  const filename = `diagnostico-${reportId}.${ext}`;

  const mem = memoryReports.get(reportId);
  if (mem) {
    return {
      filename,
      contentType,
      content:
        ext === "json"
          ? JSON.stringify(mem.report, null, 2)
          : mem.report.markdown,
    };
  }

  try {
    const dir = await resolveReportsDir();
    const filePath = path.join(dir, `${reportId}.${ext}`);
    const content = await fs.readFile(filePath, "utf8");
    return { filename, contentType, content };
  } catch {
    return null;
  }
}

export async function readLatestExecutionReport(
  format: "md" | "json" = "md",
): Promise<{ filename: string; contentType: string; content: string } | null> {
  const list = await listExecutionReports(1);
  if (list.length === 0) return null;
  return readExecutionReport(list[0].reportId, format);
}
