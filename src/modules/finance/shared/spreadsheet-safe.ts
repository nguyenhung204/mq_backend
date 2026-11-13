const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const FORMULA_START = /^\s*[=+\-@]|^[\t\r]/;

/**
 * N7: neutralise CSV/XLSX formula injection. A text cell that a spreadsheet
 * could evaluate (starts, after optional whitespace, with = + - @, or starts
 * with TAB/CR) gets a leading apostrophe so it is shown as text. Plain
 * numbers (amounts such as -12.50) are left alone.
 */
export function neutraliseFormulaCell(value: string): string {
  if (PLAIN_NUMBER.test(value)) return value;
  return FORMULA_START.test(value) ? `'${value}` : value;
}
