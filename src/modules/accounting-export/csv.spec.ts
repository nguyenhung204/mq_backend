import { CSV_BOM, csvCell, csvRow, taipeiIso, utcIso } from './csv';

describe('accounting CSV (INV-R6 formula injection, RFC 4180)', () => {
  it.each([
    '=1+1',
    '+1+1',
    '-2+3',
    '@SUM(A1)',
    '\tcmd',
    '\rcmd',
    ' =HYPERLINK("http://x")',
    '\n=1+1',
    '=cmd|calc!A0',
  ])('neutralises the text cell %j', (v) => {
    const out = csvCell(v, 'text');
    // the first character of the decoded cell is an apostrophe, never the formula character
    const decoded = out.startsWith('"')
      ? out.slice(1, -1).replace(/""/g, '"')
      : out;
    expect(decoded.startsWith("'")).toBe(true);
  });

  it('keeps ordinary text, empty cells and plain numbers untouched', () => {
    expect(csvCell('Nguyen Van A', 'text')).toBe('Nguyen Van A');
    expect(csvCell('', 'text')).toBe('');
    expect(csvCell(null, 'text')).toBe('');
    expect(csvCell('-12.50', 'num')).toBe('-12.50'); // an amount: Excel must still sum it
    expect(csvCell('1050.00', 'num')).toBe('1050'); // MQ-07: no ".00" on whole values
    expect(csvCell('-70.00', 'num')).toBe('-70');
    expect(csvCell('0.95', 'num')).toBe('0.95'); // a real fraction (rounding difference) is kept
    expect(csvCell(0n, 'num')).toBe('0');
  });

  it('a "number" cell that is not a plain number is treated as text', () => {
    expect(csvCell('=1+1', 'num')).toBe("'=1+1");
    expect(csvCell('-1+2', 'num')).toBe("'-1+2");
    expect(csvCell('1e3', 'num')).toBe('1e3');
  });

  it('a TEXT cell that merely looks like a negative number is neutralised only when it is not a plain number (names like "-5" are harmless)', () => {
    expect(csvCell('-5', 'text')).toBe('-5');
    expect(csvCell('-5+5', 'text')).toBe("'-5+5");
  });

  it('quotes cells with comma, quote, CR or LF and doubles quotes; rows end with CRLF', () => {
    expect(csvCell('a,b', 'text')).toBe('"a,b"');
    expect(csvCell('say "hi"', 'text')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2', 'text')).toBe('"line1\nline2"');
    expect(csvCell('x\ry', 'text')).toBe('"x\ry"');
    expect(csvRow(['a', '1.00', null], ['text', 'num', 'text'])).toBe(
      'a,1,\r\n',
    );
  });

  it('strips NUL and starts with a BOM constant', () => {
    expect(csvCell('a\0b', 'text')).toBe('ab');
    expect(CSV_BOM).toBe('﻿');
  });

  it('timestamps: Asia/Taipei offset and UTC, ISO 8601', () => {
    expect(taipeiIso(new Date('2026-11-19T15:30:00.123Z'))).toBe(
      '2026-11-19T23:30:00.123+08:00',
    );
    expect(taipeiIso(new Date('2026-12-31T16:00:00.000Z'))).toBe(
      '2027-01-01T00:00:00.000+08:00',
    );
    expect(utcIso(new Date('2026-11-19T15:30:00.123Z'))).toBe(
      '2026-11-19T15:30:00.123Z',
    );
    expect(taipeiIso(null)).toBe('');
    expect(utcIso('garbage')).toBe('');
  });
});
