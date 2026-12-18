import { handleSchedule } from '@vercel/schedules';
import { getAsuncionDateKey } from '../../lib/agents/daily-restaurant-job.js';
import { runDailyRestaurantBookingJob } from '../../lib/agents/daily-restaurant-booking-job.js';

export const POST = handleSchedule(async (metadata) => {
  const scheduledDate = metadata?.scheduledAt instanceof Date ? metadata.scheduledAt : new Date();
  const dateKey = getAsuncionDateKey(scheduledDate);
  const executionId = metadata?.executionId || null;

  const result = await runDailyRestaurantBookingJob({
    dateKey,
    executionId,
    timeoutMs: 12000
  });

  console.log('[schedule:daily-restaurant-booking]', JSON.stringify({
    scheduleName: metadata?.name || 'daily-restaurant-booking',
    executionId,
    scheduledAt: scheduledDate.toISOString(),
    result
  }));
});
