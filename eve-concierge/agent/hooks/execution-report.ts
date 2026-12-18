import {
  calls,
  deliveries,
  failure,
  reply,
  turn,
  usage,
} from "eve/events";
import { defineHook } from "eve/hooks";
import { isScheduleAuth } from "eve/schedules";
import type { ExecutionSnapshot, ToolCallSnapshot } from "../lib/execution-report";

const reportedKeys = new Set<string>();

function rememberReportedKey(key: string): boolean {
  if (reportedKeys.has(key)) return false;
  reportedKeys.add(key);
  if (reportedKeys.size > 500) {
    const first = reportedKeys.values().next().value;
    if (first) reportedKeys.delete(first);
  }
  return true;
}

function asIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

function extractTextFromParts(items: readonly unknown[]): string {
  const chunks: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const part = item as Record<string, unknown>;
    if (typeof part.value === "string" && part.value.trim()) {
      chunks.push(part.value);
    } else if (typeof part.text === "string" && part.text.trim()) {
      chunks.push(part.text);
    }
  }
  return chunks.join("\n").trim();
}

function extractDeliveryText(deliveryList: readonly unknown[]): string | null {
  const parts: string[] = [];
  for (const item of deliveryList) {
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const content = d.content ?? d.message ?? d.input;
    if (typeof content === "string" && content.trim()) {
      parts.push(content.trim());
    } else if (Array.isArray(content)) {
      const txt = extractTextFromParts(content);
      if (txt) parts.push(txt);
    } else if (content && typeof content === "object") {
      const obj = content as Record<string, unknown>;
      if (typeof obj.text === "string" && obj.text.trim()) {
        parts.push(obj.text.trim());
      }
    }
  }
  return parts.length ? parts.join("\n---\n") : null;
}

function mapCalls(rawCalls: readonly unknown[]): {
  toolCalls: ToolCallSnapshot[];
  skillsLoaded: string[];
} {
  const toolCalls: ToolCallSnapshot[] = [];
  const skillsLoaded: string[] = [];

  for (const item of rawCalls) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const name = String(c.name || c.toolName || "unknown");
    const kind = typeof c.kind === "string" ? c.kind : "tool";
    const input = c.input;
    const outcome =
      typeof c.outcome === "string"
        ? c.outcome
        : typeof c.state === "string"
          ? c.state
          : "unknown";

    if (kind === "load-skill" || name === "eve__skill") {
      const skillName =
        input && typeof input === "object" && typeof (input as Record<string, unknown>).name === "string"
          ? String((input as Record<string, unknown>).name)
          : name;
      skillsLoaded.push(skillName);
      continue;
    }

    const errVal = c.error;
    const errorMsg =
      typeof errVal === "string"
        ? errVal
        : errVal && typeof errVal === "object" && typeof (errVal as Record<string, unknown>).message === "string"
          ? String((errVal as Record<string, unknown>).message)
          : null;

    toolCalls.push({
      callId: String(c.callId || c.id || ""),
      name,
      kind,
      outcome,
      input,
      output: c.output,
      error: errorMsg,
      startedAt: asIso(c.startedAt),
      finishedAt: asIso(c.finishedAt ?? c.settledAt),
    });
  }

  return { toolCalls, skillsLoaded };
}

export default defineHook({
  events: {
    async "turn.settled"(event, ctx) {
      try {
        const eventData = (event.data ?? {}) as unknown as Record<string, unknown>;
        const eventScope = (event.scope ?? {}) as unknown as Record<string, unknown>;
        const turnId = String(
          eventData.turnId ?? eventScope.turnId ?? ctx.turn?.id ?? "",
        );
        if (!turnId || !rememberReportedKey(`${ctx.session.id}:${turnId}`)) {
          return;
        }

        const turnObs = turn(ctx.view, turnId) as
          | Record<string, unknown>
          | undefined;
        const turnCalls = calls(ctx.view, { turnId });
        const { toolCalls, skillsLoaded } = mapCalls(turnCalls);
        const turnDeliveries = deliveries(ctx.view, { turnId });
        const replyParts = reply(ctx.view, turnId);
        const turnFailure = failure(ctx.view, turnId) as
          | Record<string, unknown>
          | undefined;
        const sessionUsage = usage(ctx.view) as unknown as
          | Record<string, unknown>
          | undefined;

        const isScheduled = isScheduleAuth(ctx.session.auth.current);
        const outcome = String(
          eventData.outcome ?? turnObs?.outcome ?? "completed",
        );

        const snapshot: ExecutionSnapshot = {
          sessionId: ctx.session.id,
          turnId,
          trigger: isScheduled ? "schedule" : "user",
          channelKind: ctx.channel?.kind ?? (isScheduled ? "schedule" : "eve"),
          outcome,
          startedAt: asIso(turnObs?.startedAt),
          finishedAt: asIso(turnObs?.settledAt ?? ctx.now),
          userInput: extractDeliveryText(turnDeliveries),
          replyText: extractTextFromParts(replyParts) || null,
          toolCalls,
          skillsLoaded,
          usage: sessionUsage
            ? {
                inputTokens: Number(sessionUsage.inputTokens ?? 0),
                outputTokens: Number(sessionUsage.outputTokens ?? 0),
                totalTokens: Number(sessionUsage.totalTokens ?? 0),
                costUsd:
                  typeof sessionUsage.costUsd === "number"
                    ? sessionUsage.costUsd
                    : undefined,
              }
            : null,
          failure: turnFailure
            ? {
                code:
                  typeof turnFailure.code === "string"
                    ? turnFailure.code
                    : null,
                message:
                  typeof turnFailure.message === "string"
                    ? turnFailure.message
                    : null,
              }
            : null,
        };

        const { buildDiagnosticReport, saveExecutionReport } = await import(
          "../lib/execution-report"
        );
        const report = buildDiagnosticReport(snapshot, ctx.now);
        const saved = await saveExecutionReport(report);

        const streamMarkdown =
          report.markdown.length > 64_000
            ? `${report.markdown.slice(0, 64_000)}\n\n_[Relatório truncado em 64 KB para envio no stream]_`
            : report.markdown;

        ctx.emitData(
          "execution-report",
          {
            reportId: saved.reportId,
            filename: `diagnostico-${saved.reportId}.md`,
            createdAt: report.createdAt,
            outcome: report.snapshot.outcome,
            status: report.status,
            filePathMd: saved.filePathMd,
            downloadMarkdownUrl: saved.downloadMarkdownUrl,
            downloadJsonUrl: saved.downloadJsonUrl,
            findingsCount: report.findings.length,
            recommendationsCount: report.recommendations.length,
            markdown: streamMarkdown,
          },
          { id: saved.reportId, scope: "turn" },
        );
      } catch (err) {
        console.warn("[execution-report hook] Erro ao gerar relatório:", err);
      }
    },

    async "session.ended"(event, ctx) {
      try {
        const eventData = (event.data ?? {}) as unknown as Record<string, unknown>;
        const outcome = String(eventData.outcome ?? "ended");
        if (outcome !== "failed") return;

        const key = `${ctx.session.id}:session-ended`;
        if (!rememberReportedKey(key)) return;

        const sessionFailure = failure(ctx.view) as
          | Record<string, unknown>
          | undefined;
        const allCalls = calls(ctx.view, {});
        const { toolCalls, skillsLoaded } = mapCalls(allCalls);
        const isScheduled = isScheduleAuth(ctx.session.auth.current);

        const snapshot: ExecutionSnapshot = {
          sessionId: ctx.session.id,
          turnId: ctx.turn?.id ?? null,
          trigger: isScheduled ? "schedule" : "user",
          channelKind: ctx.channel?.kind ?? (isScheduled ? "schedule" : "eve"),
          outcome: "failed",
          finishedAt: ctx.now.toISOString(),
          userInput: null,
          replyText: null,
          toolCalls,
          skillsLoaded,
          failure: sessionFailure
            ? {
                code:
                  typeof sessionFailure.code === "string"
                    ? sessionFailure.code
                    : null,
                message:
                  typeof sessionFailure.message === "string"
                    ? sessionFailure.message
                    : null,
              }
            : {
                code: "SESSION_FAILED",
                message: "Sessão encerrada por falha terminal.",
              },
        };

        const { buildDiagnosticReport, saveExecutionReport } = await import(
          "../lib/execution-report"
        );
        const report = buildDiagnosticReport(snapshot, ctx.now);
        await saveExecutionReport(report);
      } catch (err) {
        console.warn("[execution-report hook] Erro em session.ended:", err);
      }
    },
  },
});
