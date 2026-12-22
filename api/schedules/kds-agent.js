import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { getAsuncionDateKey } from '../../lib/agents/daily-restaurant-job.js';
import { runKdsAgentJob } from '../../lib/agents/kds-agent-job.js';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  try {
    const result = await runKdsAgentJob({
      now: scheduledDate,
      dateKey,
      executionId,
      timeoutMs: 12000
    });

    metric('agent.run', 1, { agent: 'kds', outcome: result?.action || 'ok' });
    console.log('[schedule:kds-agent]', JSON.stringify({
      scheduleName: metadata?.name || 'kds-agent',
      executionId,
      scheduledAt: scheduledDate.toISOString(),
      result
    }));
  } catch (err) {
    metric('agent.run', 1, { agent: 'kds', outcome: 'error' });
    throw err;
  } finally {
    metric('agent.run.duration_ms', Math.round(performance.now() - startedAt), { agent: 'kds' });
  }
});
