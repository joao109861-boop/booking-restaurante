import 'dotenv/config';
import { runUserBookingJob } from '../lib/agents/user-booking-job.js';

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
  const startTimeArg = argv.find(a => a.startsWith('--start-time='));
  const count = parsePositiveIntArg(argv, '--count=');

  const options = {
    dryRun: args.has('--dry-run'),
    force: args.has('--force'),
    advanceNow: args.has('--advance-now'),
    completeNow: args.has('--complete-now'),
    simulateFaults: args.has('--simulate-faults'),
    standaloneCustomer: args.has('--standalone-customer'),
    runProbes: !args.has('--no-probes'),
    includeNoShow: !args.has('--no-show=false')
  };

  if (dateArg) {
    options.dateKey = dateArg.slice('--date='.length).trim();
  }
  if (baseUrlArg) {
    options.baseUrl = baseUrlArg.slice('--base-url='.length).trim();
  }
  if (startTimeArg) {
    options.startTime = startTimeArg.slice('--start-time='.length).trim();
  }
  if (count !== undefined) {
    options.count = count;
  }

  return options;
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  const result = await runUserBookingJob(options);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('[user-booking] Falha:', error);
  process.exitCode = 1;
}
