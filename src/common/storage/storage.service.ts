import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import sharp from 'sharp';
import { MemoryStore } from '../../infra/memory/memory.store';
import { badRequest } from '../errors/http.exceptions';

const ALLOWED = new Set(['image/jpeg', 'image/png', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;

const AVATAR_ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);
const AVATAR_MAX_BYTES = 3 * 1024 * 1024;
const AVATAR_MAX_EDGE = 512;

/** EICAR test signature — always rejected by the scan stub. */
const EICAR_MARKER = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';

export interface UploadedDocument {
  url: string;
  mime: string;
  size: number;
  key: string;
}

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly bucket: string;
  private readonly provider: 'minio' | 'memory';
  private s3: S3Client | null = null;

  constructor(private readonly store: MemoryStore) {
    this.bucket = process.env.STORAGE_BUCKET ?? 'mq-shopping';
    const explicit = process.env.STORAGE_PROVIDER?.toLowerCase();
    const hasEndpoint = Boolean(process.env.S3_ENDPOINT?.trim());
    this.provider =
      process.env.NODE_ENV === 'test' || process.env.STORAGE_PROVIDER === 'memory'
        ? 'memory'
        : explicit === 'minio' || (hasEndpoint && explicit !== 'local')
          ? 'minio'
          : hasEndpoint
            ? 'minio'
            : 'memory';
  }

  async onModuleInit(): Promise<void> {
    if (this.provider !== 'minio') return;
    this.s3 = this.createS3Client();
    await this.ensureBucket();
  }

  private createS3Client(): S3Client {
    const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9010';
    return new S3Client({
      endpoint,
      region: process.env.S3_REGION ?? 'us-east-1',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY ?? 'minioadmin',
        secretAccessKey: process.env.S3_SECRET_KEY ?? 'minioadmin',
      },
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    });
  }

  private async ensureBucket(): Promise<void> {
    if (!this.s3) return;
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
      this.logger.log(`MinIO bucket ready: ${this.bucket}`);
    } catch {
      try {
        await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Created MinIO bucket: ${this.bucket}`);
      } catch (err) {
        this.logger.error(
          `Failed to ensure MinIO bucket ${this.bucket}: ${(err as Error).message}`,
        );
      }
    }
  }

  /** Prefer CDN base when set; else STORAGE_PUBLIC_URL / MinIO path-style URL. */
  private publicUrl(key: string): string {
    const cdn = process.env.STORAGE_CDN_URL?.trim().replace(/\/$/, '');
    const publicBase = process.env.STORAGE_PUBLIC_URL?.trim().replace(/\/$/, '');
    const fallback = `${(process.env.S3_ENDPOINT ?? 'http://localhost:9010').replace(/\/$/, '')}/${this.bucket}`;
    const base = cdn || publicBase || fallback;
    return `${base}/${key}`;
  }

  /**
   * MVP virus-scan hook: always reject EICAR; when VIRUS_SCAN_ENABLED=1 log full-scan stub.
   * Swap for ClamAV/cloud scanner later without changing callers.
   */
  async scanBuffer(buffer: Buffer, context = 'upload'): Promise<void> {
    if (buffer.includes(Buffer.from(EICAR_MARKER))) {
      throw badRequest('VIRUS_DETECTED', 'File failed virus scan');
    }
    if (process.env.VIRUS_SCAN_ENABLED === '1') {
      this.logger.debug(`virus.scan.stub ok context=${context} bytes=${buffer.length}`);
    }
  }

  async uploadShopDocument(input: {
    ownerId: string;
    filename: string;
    mime: string;
    buffer: Buffer;
  }): Promise<UploadedDocument> {
    await this.scanBuffer(input.buffer, 'shop-document');
    return this.uploadObject({
      folder: `shops/${input.ownerId}`,
      filename: input.filename,
      mime: input.mime,
      buffer: input.buffer,
    });
  }

  /**
   * Profile avatar: jpeg/png/webp ≤3MB → virus stub → resize max 512 → WebP → store.
   */
  async uploadAvatar(input: {
    ownerId: string;
    mime: string;
    buffer: Buffer;
  }): Promise<UploadedDocument> {
    if (!AVATAR_ALLOWED.has(input.mime)) {
      throw badRequest('AVATAR_INVALID', 'Avatar must be jpeg, png, or webp');
    }
    if (input.buffer.length > AVATAR_MAX_BYTES) {
      throw badRequest('AVATAR_TOO_LARGE', 'Avatar must be at most 3MB');
    }

    await this.scanBuffer(input.buffer, 'avatar');

    let webp: Buffer;
    try {
      webp = await sharp(input.buffer)
        .rotate()
        .resize({
          width: AVATAR_MAX_EDGE,
          height: AVATAR_MAX_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 80 })
        .toBuffer();
    } catch {
      throw badRequest('AVATAR_INVALID', 'Avatar image could not be processed');
    }

    return this.putObject({
      folder: `avatars/${input.ownerId}`,
      filename: 'avatar.webp',
      mime: 'image/webp',
      buffer: webp,
    });
  }

  /** Generic upload for shop docs, product images, etc. */
  async uploadObject(input: {
    folder: string;
    filename: string;
    mime: string;
    buffer: Buffer;
  }): Promise<UploadedDocument> {
    if (!ALLOWED.has(input.mime)) {
      throw badRequest('DOCUMENT_INVALID', 'File must be jpeg, png, or pdf');
    }
    if (input.buffer.length > MAX_BYTES) {
      throw badRequest('DOCUMENT_TOO_LARGE', 'File must be at most 10MB');
    }

    return this.putObject(input);
  }

  /**
   * Best-effort delete. Only removes keys under `avatars/{ownerId}/` when ownerId is set.
   */
  async deleteObject(keyOrUrl: string, opts?: { ownerId?: string }): Promise<boolean> {
    const key = this.resolveObjectKey(keyOrUrl);
    if (!key) return false;

    if (opts?.ownerId) {
      const prefix = `avatars/${opts.ownerId}/`;
      if (!key.startsWith(prefix)) {
        this.logger.warn(`Refusing to delete key outside avatar prefix: ${key}`);
        return false;
      }
    }

    if (this.provider === 'minio') {
      if (!this.s3) this.s3 = this.createS3Client();
      try {
        await this.s3.send(
          new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        );
        return true;
      } catch (err) {
        this.logger.warn(`Failed to delete MinIO object ${key}: ${(err as Error).message}`);
        return false;
      }
    }

    return this.store.files.delete(key);
  }

  /** Extract storage key from public/CDN/memory URL or raw key. */
  resolveObjectKey(keyOrUrl: string): string | null {
    const raw = keyOrUrl.trim();
    if (!raw) return null;

    if (!raw.includes('://') && !raw.startsWith('http')) {
      return raw.replace(/^\//, '');
    }

    const memoryPrefix = `storage://${this.bucket}/`;
    if (raw.startsWith(memoryPrefix)) {
      return raw.slice(memoryPrefix.length);
    }

    const candidates = [
      process.env.STORAGE_CDN_URL,
      process.env.STORAGE_PUBLIC_URL,
      `${(process.env.S3_ENDPOINT ?? 'http://localhost:9010').replace(/\/$/, '')}/${this.bucket}`,
    ]
      .map((b) => b?.trim().replace(/\/$/, ''))
      .filter((b): b is string => Boolean(b));

    for (const base of candidates) {
      if (raw.startsWith(`${base}/`)) {
        return raw.slice(base.length + 1);
      }
    }

    const marker = `/${this.bucket}/`;
    const idx = raw.indexOf(marker);
    if (idx >= 0) {
      return raw.slice(idx + marker.length);
    }

    return null;
  }

  private async putObject(input: {
    folder: string;
    filename: string;
    mime: string;
    buffer: Buffer;
  }): Promise<UploadedDocument> {
    const safeName = input.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const key = `${input.folder.replace(/^\/|\/$/g, '')}/${randomUUID()}-${safeName}`;

    if (this.provider === 'minio') {
      if (!this.s3) this.s3 = this.createS3Client();
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: input.buffer,
          ContentType: input.mime,
        }),
      );
      return {
        url: this.publicUrl(key),
        mime: input.mime,
        size: input.buffer.length,
        key,
      };
    }

    // Test / fallback: memory (+ optional local disk)
    this.store.files.set(key, {
      mime: input.mime,
      bytes: input.buffer,
      size: input.buffer.length,
    });
    const localPath = process.env.STORAGE_LOCAL_PATH;
    if (localPath && process.env.NODE_ENV !== 'test') {
      mkdirSync(localPath, { recursive: true });
      writeFileSync(join(localPath, key.replace(/\//g, '_')), input.buffer);
    }
    return {
      url: `storage://${this.bucket}/${key}`,
      mime: input.mime,
      size: input.buffer.length,
      key,
    };
  }
}
