import { hashRequestBody, stableStringify } from './hash-request-body';

describe('hashRequestBody', () => {
  it('is stable across key order', () => {
    const a = hashRequestBody({ b: 1, a: 2 });
    const b = hashRequestBody({ a: 2, b: 1 });
    expect(a).toBe(b);
  });

  it('differs when body differs', () => {
    expect(hashRequestBody({ a: 1 })).not.toBe(hashRequestBody({ a: 2 }));
  });

  it('stableStringify sorts nested keys', () => {
    expect(stableStringify({ z: { b: 1, a: 2 }, y: 3 })).toBe(
      '{"y":3,"z":{"a":2,"b":1}}',
    );
  });
});
