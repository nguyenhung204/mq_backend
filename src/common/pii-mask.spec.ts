import { maskEmail, maskName } from './pii-mask';

describe('pii-mask', () => {
  it('masks emails', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@e***.com');
    expect(maskEmail('a@b.co.uk')).toBe('a***@b***.uk');
    expect(maskEmail('weird')).toBe('***');
    expect(maskEmail(null)).toBe('***');
  });
  it('masks names', () => {
    expect(maskName('Nguyen Van A')).toBe('N*** V*** A***');
    expect(maskName('  ')).toBeNull();
    expect(maskName(null)).toBeNull();
  });
  it('F10: never splits a surrogate pair', () => {
    expect(maskEmail('😀bob@ex.com')).toBe('😀***@e***.com');
    expect(maskEmail('bob@😀x.com')).toBe('b***@😀***.com');
    expect(maskName('😀 Bob')).toBe('😀*** B***');
  });
});
