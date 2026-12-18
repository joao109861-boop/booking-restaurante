import 'dotenv/config';
import { runDailyRestaurantBookingJob } from '../lib/agents/daily-restaurant-booking-job.js';

function parsePositiveIntArg(argv, prefix) {
  const rawArg = argv.find(a => a.startsWith(prefix));
  if (!rawArg) return undefined;
  const value = rawArg.slice(prefix.length).trim();
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== value) {
    throw new Error(`Argumento inválido para ${prefix}: "${value}". Informe um inteiro positivo.`);
  }
  return parsed;
}

function parseCliArgs(argv) {
  const args = new Set(argv);
  const dateArg = argv.find(a => a.startsWith('--date='));
  const baseUrlArg = argv.find(a => a.startsWith('--base-url='));
  const count = parsePositiveIntArg(argv, '--count=');
  const maxUsers = parsePositiveIntArg(argv, '--max-users=');

  const options = {
    dryRun: args.has('--dry-run'),
    force: args.has('--force')
  };

  if (dateArg) {
    options.dateKey = dateArg.slice('--date='.length).trim();
  }
  if (count !== undefined) {
    options.count = count;
  }
  if (maxUsers !== undefined) {
    options.maxUsers = maxUsers;
  }
  if (baseUrlArg) {
    options.baseUrl = baseUrlArg.slice('--base-url='.length).trim();
  }

  return options;
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  const result = await runDailyRestaurantBookingJob(options);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('[daily-restaurant-booking] Falha:', error);
  process.exitCode = 1;
}
