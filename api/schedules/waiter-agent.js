import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { getAsuncionDateKey } from '../../lib/agents/daily-restaurant-job.js';
import { runWaiterAgentJob } from '../../lib/agents/waiter-agent-job.js';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  try {
    const result = await runWaiterAgentJob({
      now: scheduledDate,
      dateKey,
      executionId,
      attendDelayMin: 0,
      timeoutMs: 12000
    });

    metric('agent.run', 1, { agent: 'waiter', outcome: result?.action || 'ok' });
    console.log('[schedule:waiter-agent]', JSON.stringify({
      scheduleName: metadata?.name || 'waiter-agent',
      executionId,
      scheduledAt: scheduledDate.toISOString(),
      result
    }));
  } catch (err) {
    metric('agent.run', 1, { agent: 'waiter', outcome: 'error' });
    throw err;
  } finally {
    metric('agent.run.duration_ms', Math.round(performance.now() - startedAt), { agent: 'waiter' });
  }
});
