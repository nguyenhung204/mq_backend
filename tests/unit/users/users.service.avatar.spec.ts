import sharp from 'sharp';
import { StorageService } from '../../../src/common/storage/storage.service';
import { MemoryStore } from '../../../src/infra/memory/memory.store';
import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

describe('StorageService.uploadAvatar', () => {
  const prevProvider = process.env.STORAGE_PROVIDER;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.STORAGE_PROVIDER = 'memory';
    process.env.NODE_ENV = 'test';
  });

  afterAll(() => {
    if (prevProvider === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = prevProvider;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('converts jpeg to webp and stores under avatars/', async () => {
    const store = new MemoryStore();
    const storage = new StorageService(store);
    const jpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .jpeg()
      .toBuffer();

    const uploaded = await storage.uploadAvatar({
      ownerId: 'user-1',
      mime: 'image/jpeg',
      buffer: jpeg,
    });

    expect(uploaded.mime).toBe('image/webp');
    expect(uploaded.key).toMatch(/^avatars\/user-1\/.+\.webp$/);
    expect(uploaded.url).toContain(uploaded.key);
    const saved = store.files.get(uploaded.key);
    expect(saved?.mime).toBe('image/webp');
    expect(saved?.bytes.length).toBeGreaterThan(0);
  });

  it('resizes so longest edge is at most 512', async () => {
    const store = new MemoryStore();
    const storage = new StorageService(store);
    const jpeg = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .jpeg()
      .toBuffer();

    const uploaded = await storage.uploadAvatar({
      ownerId: 'user-1',
      mime: 'image/jpeg',
      buffer: jpeg,
    });

    const meta = await sharp(store.files.get(uploaded.key)!.bytes).metadata();
    expect(meta.width).toBeLessThanOrEqual(512);
    expect(meta.height).toBeLessThanOrEqual(512);
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(512);
  });

  it('rejects EICAR virus stub payload', async () => {
    const store = new MemoryStore();
    const storage = new StorageService(store);
    const buffer = Buffer.from(
      `X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`,
    );

    await expect(
      storage.uploadAvatar({
        ownerId: 'user-1',
        mime: 'image/jpeg',
        buffer,
      }),
    ).rejects.toMatchObject({ response: { code: 'VIRUS_DETECTED' } });
  });

  it('rejects files larger than 3MB', async () => {
    const store = new MemoryStore();
    const storage = new StorageService(store);
    const buffer = Buffer.alloc(3 * 1024 * 1024 + 1, 1);

    await expect(
      storage.uploadAvatar({
        ownerId: 'user-1',
        mime: 'image/png',
        buffer,
      }),
    ).rejects.toMatchObject({ response: { code: 'AVATAR_TOO_LARGE' } });
  });

  it('rejects non-image mime', async () => {
    const store = new MemoryStore();
    const storage = new StorageService(store);

    await expect(
      storage.uploadAvatar({
        ownerId: 'user-1',
        mime: 'application/pdf',
        buffer: Buffer.from('%PDF'),
      }),
    ).rejects.toMatchObject({ response: { code: 'AVATAR_INVALID' } });
  });
});

describe('UsersService.uploadAvatar', () => {
  const prevProvider = process.env.STORAGE_PROVIDER;
  const prevNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.STORAGE_PROVIDER = 'memory';
    process.env.NODE_ENV = 'test';
  });

  afterAll(() => {
    if (prevProvider === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = prevProvider;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });

  it('updates profile avatarUrl with webp storage key', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'avatar@example.com');
    const jpeg = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const me = await stack.users.uploadAvatar(buyer.user.id, {
      mime: 'image/jpeg',
      buffer: jpeg,
    });

    expect(me.avatarUrl).toMatch(/\.webp$/);
    expect(me.avatarUrl).toContain(`avatars/${buyer.user.id}/`);
  });

  it('deletes previous avatar object when replacing', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'avatar2@example.com');
    const makeJpeg = (r: number) =>
      sharp({
        create: { width: 16, height: 16, channels: 3, background: { r, g: 0, b: 0 } },
      })
        .jpeg()
        .toBuffer();

    const first = await stack.users.uploadAvatar(buyer.user.id, {
      mime: 'image/jpeg',
      buffer: await makeJpeg(10),
    });
    const firstKey = stack.storage.resolveObjectKey(first.avatarUrl!);
    expect(firstKey).toBeTruthy();
    expect(stack.store.files.has(firstKey!)).toBe(true);

    const second = await stack.users.uploadAvatar(buyer.user.id, {
      mime: 'image/jpeg',
      buffer: await makeJpeg(200),
    });
    expect(second.avatarUrl).not.toBe(first.avatarUrl);
    expect(stack.store.files.has(firstKey!)).toBe(false);
    const secondKey = stack.storage.resolveObjectKey(second.avatarUrl!);
    expect(stack.store.files.has(secondKey!)).toBe(true);
  });
});
