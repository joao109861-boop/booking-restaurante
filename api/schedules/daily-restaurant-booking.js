import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { getAsuncionDateKey } from '../../lib/agents/daily-restaurant-job.js';
import { runDailyRestaurantBookingJob } from '../../lib/agents/daily-restaurant-booking-job.js';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  try {
    const result = await runDailyRestaurantBookingJob({
      dateKey,
      executionId,
      timeoutMs: 12000
    });

    metric('agent.run', 1, { agent: 'daily-booking', outcome: result?.action || 'ok' });
    console.log('[schedule:daily-restaurant-booking]', JSON.stringify({
      scheduleName: metadata?.name || 'daily-restaurant-booking',
      executionId,
      scheduledAt: scheduledDate.toISOString(),
      result
    }));
  } catch (err) {
    metric('agent.run', 1, { agent: 'daily-booking', outcome: 'error' });
    throw err;
  } finally {
    metric('agent.run.duration_ms', Math.round(performance.now() - startedAt), { agent: 'daily-booking' });
  }
});
