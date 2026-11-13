import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { Readable } from 'stream';

function stripTrailingSlash(value: string): string {
  return value.replace(/\/$/, '');
}

function originFromPublicUrl(publicUrl: string): string | undefined {
  try {
    return new URL(publicUrl).origin;
  } catch {
    return undefined;
  }
}

/** Catalog / storefront assets — anonymous GetObject is OK. */
const PUBLIC_OBJECT_PREFIXES = [
  'products/',
  'banners/',
  'avatars/',
  'marketing/',
  'shops/',
  'reviews/',
] as const;

/** Backups, KYC, payment proofs, RMA evidence, finance exports. */
const PRIVATE_OBJECT_PREFIXES = [
  'backups/',
  'orders/',
  'rma/',
  'shop-documents/',
  'reports/',
] as const;

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly client: S3Client;
  /** Signs GetObject URLs with the browser-reachable host (not Docker `minio:9000`). */
  private readonly signClient: S3Client;
  private readonly bucket: string;
  private readonly publicUrl: string;

  constructor(
    private readonly config: ConfigService,
    @InjectPinoLogger(StorageService.name)
    private readonly logger: PinoLogger,
  ) {
    const endpoint = this.config.get<string>('storage.endpoint');
    this.bucket = this.config.getOrThrow<string>('storage.bucket');
    this.publicUrl = (
      this.config.get<string>('storage.publicUrl') ??
      `${endpoint}/${this.bucket}`
    ).replace(/\/$/, '');

    const region = this.config.get<string>('storage.region') ?? 'us-east-1';
    const forcePathStyle =
      this.config.get<boolean>('storage.forcePathStyle') ?? true;
    const credentials = {
      accessKeyId: this.config.getOrThrow<string>('storage.accessKey'),
      secretAccessKey: this.config.getOrThrow<string>('storage.secretKey'),
    };

    this.client = new S3Client({
      region,
      endpoint,
      forcePathStyle,
      credentials,
    });

    const publicOrigin = originFromPublicUrl(this.publicUrl);
    this.signClient =
      publicOrigin && publicOrigin !== stripTrailingSlash(endpoint ?? '')
        ? new S3Client({
            region,
            endpoint: publicOrigin,
            forcePathStyle,
            credentials,
          })
        : this.client;
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureBucket();
    } catch (err) {
      this.logger.warn(
        { err },
        'Failed to ensure storage bucket at startup — uploads may fail until MinIO is up',
      );
    }
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      this.logger.info({ bucket: this.bucket }, 'Created storage bucket');
    }

    try {
      const policy = {
        Version: '2012-10-17',
        Statement: PUBLIC_OBJECT_PREFIXES.map((prefix) => ({
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${this.bucket}/${prefix}*`],
        })),
      };
      await this.client.send(
        new PutBucketPolicyCommand({
          Bucket: this.bucket,
          Policy: JSON.stringify(policy),
        }),
      );
    } catch (err) {
      this.logger.warn(
        { err, bucket: this.bucket },
        'Could not set prefix-scoped public-read bucket policy',
      );
    }
  }

  isPrivateObjectKey(key: string): boolean {
    return PRIVATE_OBJECT_PREFIXES.some((prefix) => key.startsWith(prefix));
  }

  async getSignedGetUrl(key: string, expiresInSeconds = 3600): Promise<string> {
    return getSignedUrl(
      this.signClient as never,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }) as never,
      { expiresIn: expiresInSeconds },
    );
  }

  /**
   * @param canSign optional per-key policy (P4); a private key it rejects is
   *   returned unsigned, i.e. unreadable. Omitted = sign every private key.
   */
  async signIfPrivateUrl(
    url: string,
    canSign?: (key: string) => boolean,
  ): Promise<string> {
    const key = this.extractKeyFromPublicUrl(url);
    if (!key || !this.isPrivateObjectKey(key)) {
      return url;
    }
    if (canSign && !canSign(key)) {
      return url;
    }
    return this.getSignedGetUrl(key);
  }

  async signPrivateUrlsIn<T>(
    value: T,
    canSign?: (key: string) => boolean,
  ): Promise<T> {
    return (await this.walkAndSign(value, canSign)) as T;
  }

  private async walkAndSign(
    value: unknown,
    canSign?: (key: string) => boolean,
  ): Promise<unknown> {
    if (typeof value === 'string') {
      return this.signIfPrivateUrl(value, canSign);
    }
    if (value instanceof Date || value instanceof Buffer) {
      return value;
    }
    if (Array.isArray(value)) {
      return Promise.all(
        value.map((item) => this.walkAndSign(item, canSign)),
      );
    }
    if (value && typeof value === 'object') {
      const entries = await Promise.all(
        Object.entries(value as Record<string, unknown>).map(
          async ([key, nested]) => [
            key,
            await this.walkAndSign(nested, canSign),
          ],
        ),
      );
      return Object.fromEntries(entries);
    }
    return value;
  }

  getPublicUrl(key: string): string {
    return `${this.publicUrl}/${key.replace(/^\//, '')}`;
  }

  extractKeyFromPublicUrl(url: string): string | null {
    const prefix = `${this.publicUrl}/`;
    if (!url.startsWith(prefix)) {
      return null;
    }
    const key = url.slice(prefix.length);
    return key.length > 0 ? key : null;
  }

  /**
   * Streams a known-size body (a file) to the bucket without buffering it in
   * memory. Private: no public cache headers.
   */
  async uploadObjectStream(
    key: string,
    body: Readable,
    contentType: string,
    contentLength: number,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
        CacheControl: 'private, no-store',
      }),
    );
  }

  async uploadObject(
    key: string,
    body: Buffer,
    contentType: string,
    opts?: { contentDisposition?: string },
  ): Promise<string> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
        ...(opts?.contentDisposition
          ? { ContentDisposition: opts.contentDisposition }
          : {}),
      }),
    );
    return this.getPublicUrl(key);
  }

  async getObjectStream(key: string): Promise<Readable> {
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!response.Body || !(response.Body instanceof Readable)) {
      throw new Error(`Storage object "${key}" has no readable body`);
    }
    return response.Body;
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
    const body = result.Body;
    if (!body) {
      throw new Error(`Empty object body for key ${key}`);
    }
    const bytes = await body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async getObjectBufferByPublicUrl(url: string): Promise<Buffer | null> {
    const key = this.extractKeyFromPublicUrl(url);
    if (!key) {
      return null;
    }
    return this.getObjectBuffer(key);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }

  async deleteByPublicUrl(url: string | null | undefined): Promise<void> {
    await this.tryDeleteByPublicUrl(url);
  }

  /** @returns false when the object still needs a retry (caller must not stamp purged). */
  async tryDeleteByPublicUrl(url: string | null | undefined): Promise<boolean> {
    if (!url) {
      return true;
    }
    const key = this.extractKeyFromPublicUrl(url);
    if (!key) {
      return true;
    }
    try {
      await this.deleteObject(key);
      return true;
    } catch (err) {
      this.logger.warn(
        { err, key, url },
        'Failed to delete storage object',
      );
      return false;
    }
  }
}
