import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { getAsuncionDateKey } from '../../lib/agents/daily-restaurant-job.js';
import { runUserBookingJob } from '../../lib/agents/user-booking-job.js';

export const POST = handleSchedule(async (metadata) => {
  const startedAt = performance.now();
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  try {
    const result = await runUserBookingJob({
      now: scheduledDate,
      dateKey,
      executionId,
      timeoutMs: 12000
    });

    metric('agent.run', 1, { agent: 'user-booking', outcome: result?.action || 'ok' });
    console.log('[schedule:user-booking]', JSON.stringify({
      scheduleName: metadata?.name || 'user-booking',
      executionId,
      scheduledAt: scheduledDate.toISOString(),
      result
    }));
  } catch (err) {
    metric('agent.run', 1, { agent: 'user-booking', outcome: 'error' });
    throw err;
  } finally {
    metric('agent.run.duration_ms', Math.round(performance.now() - startedAt), { agent: 'user-booking' });
  }
});
