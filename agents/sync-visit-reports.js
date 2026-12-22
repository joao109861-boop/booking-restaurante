import 'dotenv/config';
import { createDatabase } from '../db-adapter.js';
import { syncMissingLocalVisitReports } from '../lib/reports/visit-report-service.js';

function parseCliArgs(argv) {
  const args = new Set(argv);
  const dateArg = argv.find(a => a.startsWith('--date='));
  return {
    force: args.has('--force'),
    dateKey: dateArg ? dateArg.slice('--date='.length).trim() : null
  };
}

try {
  const options = parseCliArgs(process.argv.slice(2));
  const db = await createDatabase();
  const result = await syncMissingLocalVisitReports(db, options);
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error('[sync-visit-reports] Falha:', err);
  process.exitCode = 1;
}
