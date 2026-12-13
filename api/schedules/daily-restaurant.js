import { handleSchedule } from '@vercel/schedules';
import { getAsuncionDateKey, runDailyRestaurantJob } from '../../lib/agents/daily-restaurant-job.js';

export const POST = handleSchedule(async (metadata) => {
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  const result = await runDailyRestaurantJob({
    dateKey,
    executionId,
    timeoutMs: 6000
  });

  console.log('[schedule:daily-fictional-restaurant]', JSON.stringify({
    scheduleName: metadata?.name || 'daily-fictional-restaurant',
    executionId,
    scheduledAt: scheduledDate.toISOString(),
    result
  }));
});
