import { PasswordService } from './password.service';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes with argon2id and verifies the right password', async () => {
    const hash = await service.hash('s3cret-Pass');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(service.verify(hash, 's3cret-Pass')).resolves.toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await service.hash('s3cret-Pass');
    await expect(service.verify(hash, 'other')).resolves.toBe(false);
  });

  it('salts: same password hashes differently each time', async () => {
    const [a, b] = await Promise.all([service.hash('x'), service.hash('x')]);
    expect(a).not.toBe(b);
  });

  it('returns false (does not throw) for a malformed hash', async () => {
    await expect(service.verify('not-a-hash', 'x')).resolves.toBe(false);
    await expect(service.verify('', 'x')).resolves.toBe(false);
  });
});
