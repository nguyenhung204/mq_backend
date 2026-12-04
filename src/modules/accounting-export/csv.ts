import { neutraliseFormulaCell } from '../finance/shared/spreadsheet-safe';

/**
 * C2-4: CSV for accountants (Excel): UTF-8 with BOM, RFC 4180 quoting, CRLF rows.
 *
 * Formula injection (INV-R6): a TEXT cell that a spreadsheet could evaluate (after optional whitespace
 * it starts with = + - @, or it starts with TAB / CR) gets a leading apostrophe. NUMBER cells are
 * produced by our own formatters (`-12.50`) and are only left alone when they really are plain numbers;
 * a "number" that is not (a bug, or a value that came from user text) is treated as text.
 */
export const CSV_BOM = '﻿';
export type CellKind = 'text' | 'num';

const NUM = /^-?\d+(\.\d+)?$/;

export function csvCell(
  value: string | number | bigint | boolean | null | undefined,
  kind: CellKind,
): string {
  if (value === null || value === undefined) return '';
  let s = typeof value === 'string' ? value : String(value);
  s = s.replace(/\0/g, '');
  if (kind === 'text' || !NUM.test(s)) s = neutraliseFormulaCell(s);
  // MQ-07: whole money has no ".00"; a real fraction (rounding difference, older data) is kept so totals add up
  else s = s.replace(/\.0+$/, '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(
  cells: Array<string | number | bigint | boolean | null | undefined>,
  kinds: CellKind[],
): string {
  return `${cells.map((c, i) => csvCell(c, kinds[i] ?? 'text')).join(',')}\r\n`;
}

const TAIPEI_MS = 8 * 3600_000;

/** 2026-11-19T22:30:00.000+08:00 (Asia/Taipei is UTC+8 all year). */
export function taipeiIso(d: Date | string | null | undefined): string {
  if (!d) return '';
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return '';
  return new Date(t.getTime() + TAIPEI_MS).toISOString().replace('Z', '+08:00');
}

export function utcIso(d: Date | string | null | undefined): string {
  if (!d) return '';
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? '' : t.toISOString();
}
