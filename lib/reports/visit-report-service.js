import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVisitDiagnosticReport } from './visit-report-analyzer.js';
import { renderVisitReportPdfBuffer } from './visit-report-pdf.js';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
export const DEFAULT_VISITS_REPORTS_DIR = join(PROJECT_ROOT, 'Visits_Reports');

export async function ensureVisitReportsTable(db) {
  await db.exec(`CREATE TABLE IF NOT EXISTS user_booking_visit_reports (
    id TEXT PRIMARY KEY,
    visit_id TEXT UNIQUE,
    run_date TEXT NOT NULL,
    booking_index INTEGER,
    booking_type TEXT NOT NULL DEFAULT 'full_visit',
    restaurant_id TEXT,
    restaurant_slug TEXT,
    restaurant_name TEXT,
    customer_name TEXT,
    customer_email TEXT,
    reservation_id TEXT,
    table_code TEXT,
    waiter_name TEXT,
    visit_outcome TEXT NOT NULL,
    overall_severity TEXT NOT NULL CHECK(overall_severity IN ('OK', 'ALERTA', 'CRITICO')),
    errors_count INTEGER NOT NULL DEFAULT 0,
    warnings_count INTEGER NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    currency_code TEXT NOT NULL DEFAULT 'PYG',
    file_name TEXT NOT NULL,
    local_file_path TEXT,
    report_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );`);
  await db.exec('CREATE INDEX IF NOT EXISTS idx_visit_reports_created_at ON user_booking_visit_reports(created_at DESC);');
}

function isServerlessReadOnlyEnv() {
  return Boolean(process.env.VERCEL && !process.env.VISITS_REPORTS_DIR);
}

export function tryWriteLocalVisitReportPdf(fileName, pdfBuffer, { reportsDir = process.env.VISITS_REPORTS_DIR || DEFAULT_VISITS_REPORTS_DIR } = {}) {
  if (isServerlessReadOnlyEnv()) return null;
  try {
    mkdirSync(reportsDir, { recursive: true });
    const fullPath = join(reportsDir, fileName);
    writeFileSync(fullPath, pdfBuffer);
    return fullPath;
  } catch (err) {
    if (err?.code === 'EROFS' || err?.code === 'EACCES' || err?.code === 'EPERM') {
      return null;
    }
    throw err;
  }
}

export function unlinkLocalVisitReportPdf(fileName, localFilePath = null, { reportsDir = process.env.VISITS_REPORTS_DIR || DEFAULT_VISITS_REPORTS_DIR } = {}) {
  const candidates = new Set();
  if (localFilePath) candidates.add(localFilePath);
  if (fileName) candidates.add(join(reportsDir, fileName));

  let removed = false;
  for (const p of candidates) {
    try {
      if (existsSync(p)) {
        unlinkSync(p);
        removed = true;
      }
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'EROFS' && err?.code !== 'EACCES') {
        console.warn('[visit-report] Não foi possível excluir arquivo local:', p, err.message);
      }
    }
  }
  return removed;
}

export async function generateAndPersistVisitReport(db, {
  visit,
  probes = null,
  dateKey = null,
  now = new Date(),
  reportsDir = process.env.VISITS_REPORTS_DIR || DEFAULT_VISITS_REPORTS_DIR,
  writeLocalPdf = true
}) {
  await ensureVisitReportsTable(db);
  const reportData = await buildVisitDiagnosticReport(db, { visit, probes, dateKey, now });
  const pdfBuffer = await renderVisitReportPdfBuffer(reportData);
  const localFilePath = writeLocalPdf
    ? tryWriteLocalVisitReportPdf(reportData.fileName, pdfBuffer, { reportsDir })
    : null;

  const existing = visit?.id
    ? await db.prepare('SELECT id FROM user_booking_visit_reports WHERE visit_id=?').get(visit.id)
    : null;
  const reportId = existing?.id || randomUUID();
  const reportJson = JSON.stringify(reportData);

  if (existing?.id) {
    await db.prepare(`
      UPDATE user_booking_visit_reports
      SET run_date=?, booking_index=?, booking_type=?, restaurant_id=?, restaurant_slug=?, restaurant_name=?,
          customer_name=?, customer_email=?, reservation_id=?, table_code=?, waiter_name=?,
          visit_outcome=?, overall_severity=?, errors_count=?, warnings_count=?,
          total_amount=?, currency_code=?, file_name=?, local_file_path=?, report_json=?
      WHERE id=?
    `).run(
      reportData.runDate,
      reportData.bookingIndex,
      reportData.bookingType,
      reportData.restaurant.id,
      reportData.restaurant.slug,
      reportData.restaurant.name,
      reportData.customer.name,
      reportData.customer.email,
      visit?.reservation_id || null,
      reportData.customer.tableCode,
      reportData.customer.waiterName,
      reportData.visitOutcome,
      reportData.overallSeverity,
      reportData.errorsCount,
      reportData.warningsCount,
      reportData.financial.paidTotal,
      reportData.financial.currencyCode,
      reportData.fileName,
      localFilePath,
      reportJson,
      reportId
    );
  } else {
    await db.prepare(`
      INSERT INTO user_booking_visit_reports (
        id, visit_id, run_date, booking_index, booking_type,
        restaurant_id, restaurant_slug, restaurant_name,
        customer_name, customer_email, reservation_id, table_code, waiter_name,
        visit_outcome, overall_severity, errors_count, warnings_count,
        total_amount, currency_code, file_name, local_file_path, report_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      reportId,
      visit?.id || null,
      reportData.runDate,
      reportData.bookingIndex,
      reportData.bookingType,
      reportData.restaurant.id,
      reportData.restaurant.slug,
      reportData.restaurant.name,
      reportData.customer.name,
      reportData.customer.email,
      visit?.reservation_id || null,
      reportData.customer.tableCode,
      reportData.customer.waiterName,
      reportData.visitOutcome,
      reportData.overallSeverity,
      reportData.errorsCount,
      reportData.warningsCount,
      reportData.financial.paidTotal,
      reportData.financial.currencyCode,
      reportData.fileName,
      localFilePath,
      reportJson,
      reportData.generatedAt
    );
  }

  return {
    reportId,
    fileName: reportData.fileName,
    localFilePath,
    overallSeverity: reportData.overallSeverity,
    errorsCount: reportData.errorsCount,
    warningsCount: reportData.warningsCount,
    pdfBytes: pdfBuffer.length,
    report: reportData
  };
}

export async function syncMissingLocalVisitReports(db, {
  dateKey = null,
  force = false,
  reportsDir = process.env.VISITS_REPORTS_DIR || DEFAULT_VISITS_REPORTS_DIR
} = {}) {
  await ensureVisitReportsTable(db);
  mkdirSync(reportsDir, { recursive: true });

  const rows = dateKey
    ? await db.prepare('SELECT id, file_name, report_json FROM user_booking_visit_reports WHERE run_date=? ORDER BY created_at DESC').all(dateKey)
    : await db.prepare('SELECT id, file_name, report_json FROM user_booking_visit_reports ORDER BY created_at DESC').all();

  let written = 0;
  let skipped = 0;
  const files = [];

  for (const row of rows) {
    const destPath = join(reportsDir, row.file_name);
    if (!force && existsSync(destPath)) {
      skipped += 1;
      continue;
    }
    const parsed = JSON.parse(row.report_json);
    const pdfBuffer = await renderVisitReportPdfBuffer(parsed);
    writeFileSync(destPath, pdfBuffer);
    await db.prepare('UPDATE user_booking_visit_reports SET local_file_path=? WHERE id=?').run(destPath, row.id);
    written += 1;
    files.push(destPath);
  }

  return { total: rows.length, written, skipped, reportsDir, files };
}
