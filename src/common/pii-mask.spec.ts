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
});
