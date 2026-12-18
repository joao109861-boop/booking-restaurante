import 'dotenv/config';
import { createDatabase } from '../db-adapter.js';
import {
  repairLegacyDemoTableLayouts,
  repairLegacyDemoWaiters,
  runDailyRestaurantJob
} from '../lib/agents/daily-restaurant-job.js';

function parseCliArgs(argv) {
  const args = new Set(argv);
  const dateArg = argv.find(a => a.startsWith('--date='));
  return {
    dryRun: args.has('--dry-run'),
    force: args.has('--force'),
    repairDemoTables: args.has('--repair-demo-tables'),
    repairDemoWaiters: args.has('--repair-demo-waiters'),
    dateKey: dateArg ? dateArg.slice('--date='.length).trim() : undefined
  };
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.repairDemoTables || options.repairDemoWaiters) {
    const db = await createDatabase();
    const payload = { action: 'repaired' };
    if (options.repairDemoTables) {
      payload.repairedDemoRestaurants = await repairLegacyDemoTableLayouts(db);
    }
    if (options.repairDemoWaiters) {
      payload.repairedDemoWaiters = await repairLegacyDemoWaiters(db);
    }
    console.log(JSON.stringify(payload, null, 2));
  } else {
    const result = await runDailyRestaurantJob(options);
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error('[daily-restaurant-agent] Falha:', error);
  process.exitCode = 1;
}
