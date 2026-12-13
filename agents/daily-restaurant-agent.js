import 'dotenv/config';
import { runDailyRestaurantJob } from '../lib/agents/daily-restaurant-job.js';

function parseCliArgs(argv) {
  const args = new Set(argv);
  const dateArg = argv.find(a => a.startsWith('--date='));
  return {
    dryRun: args.has('--dry-run'),
    force: args.has('--force'),
    dateKey: dateArg ? dateArg.slice('--date='.length).trim() : undefined
  };
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  const result = await runDailyRestaurantJob(options);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('[daily-restaurant-agent] Falha:', error);
  process.exitCode = 1;
}
