/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Spreadsheet/CSV cell sanitisation — formula (CSV) injection defence.
 *
 * A spreadsheet cell whose text begins with `= + - @` (or a leading TAB/CR) is evaluated
 * as a formula by Excel/LibreOffice/Sheets on open — so an attacker who can set a value
 * that lands in an export (a node name, an assessment answer, a job title) can ship a
 * formula (`=cmd|…`, `=HYPERLINK(…)`, data-exfil via `=WEBSERVICE(…)`) to whoever opens
 * the file. The OWASP mitigation is to prefix the offending cell with a single quote so
 * it can no longer start with a trigger character; the value is preserved, just rendered
 * as literal text.
 *
 * Use `csvField` for raw CSV writers (neutralise + RFC-4180 quote in one step) and
 * `xlsxCell` for user-controlled string cells handed to ExcelJS. (ExcelJS already stores
 * plain strings as typed string cells rather than formulas, so `xlsxCell` is
 * defence-in-depth for the case where a recipient re-saves the sheet as CSV.)
 */

/** First-character triggers that make a spreadsheet treat the cell as a formula. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Prefix a `'` if the string would otherwise be parsed as a formula; otherwise unchanged. */
export function neutralizeFormula(s: string): string {
  return FORMULA_PREFIX.test(s) ? `'${s}` : s;
}

/** Neutralise formula injection AND RFC-4180-quote a value for a raw CSV field. */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const safe = neutralizeFormula(raw);
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Neutralise a user-controlled string destined for an ExcelJS string cell (null/undefined → ''). */
export function xlsxCell(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return neutralizeFormula(String(value));
}
