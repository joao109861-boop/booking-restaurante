import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { getAsuncionDateKey, runDailyRestaurantJob } from '../../lib/agents/daily-restaurant-job.js';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  try {
    const result = await runDailyRestaurantJob({
      dateKey,
      executionId,
      timeoutMs: 6000
    });

    metric('agent.run', 1, { agent: 'daily-restaurant', outcome: result?.action || 'ok' });
    console.log('[schedule:daily-fictional-restaurant]', JSON.stringify({
      scheduleName: metadata?.name || 'daily-fictional-restaurant',
      executionId,
      scheduledAt: scheduledDate.toISOString(),
      result
    }));
  } catch (err) {
    metric('agent.run', 1, { agent: 'daily-restaurant', outcome: 'error' });
    throw err;
  } finally {
    metric('agent.run.duration_ms', Math.round(performance.now() - startedAt), { agent: 'daily-restaurant' });
  }
});
