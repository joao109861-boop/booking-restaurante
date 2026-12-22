import 'dotenv/config';
import { runWaiterAgentJob } from '../lib/agents/waiter-agent-job.js';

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
  const intervalSec = parsePositiveIntArg(argv, '--interval-sec=') ?? 20;

  const options = {
    dryRun: args.has('--dry-run'),
    force: args.has('--force'),
    ignoreWindow: args.has('--ignore-window') || args.has('--force'),
    simulateFaults: args.has('--simulate-faults'),
    watch: args.has('--watch'),
    intervalSec
  };

  if (dateArg) options.dateKey = dateArg.slice('--date='.length).trim();
  if (baseUrlArg) options.baseUrl = baseUrlArg.slice('--base-url='.length).trim();

  return options;
}

async function runOnce(options) {
  const result = await runWaiterAgentJob(options);
  console.log(JSON.stringify(result, null, 2));
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.watch) {
    console.log(`[waiter-agent] Modo watch ativo (intervalo: ${options.intervalSec}s). Ctrl+C para encerrar.`);
    await runOnce(options);
    setInterval(() => {
      runOnce(options).catch(err => console.error('[waiter-agent] Erro no ciclo:', err.message));
    }, options.intervalSec * 1000);
  } else {
    await runOnce(options);
  }
} catch (error) {
  console.error('[waiter-agent] Falha:', error);
  process.exitCode = 1;
}
