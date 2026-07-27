export default () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '3000', 10),
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  typeormSync: process.env.TYPEORM_SYNC === 'true',
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessTtlSeconds: parseInt(process.env.JWT_ACCESS_TTL_SECONDS ?? '900', 10),
    refreshTtlSeconds: parseInt(
      process.env.JWT_REFRESH_TTL_SECONDS ?? '604800',
      10,
    ),
  },
  otp: {
    ttlMinutes: parseInt(process.env.OTP_TTL_MINUTES ?? '10', 10),
    logPlaintext: process.env.OTP_LOG_PLAINTEXT === '1',
  },
  mail: {
    provider: process.env.MAIL_PROVIDER ?? 'resend',
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.MAIL_FROM ?? 'MQ Shopping <noreply@localhost>',
  },
  storage: {
    provider: process.env.STORAGE_PROVIDER ?? 'minio',
    endpoint: process.env.S3_ENDPOINT,
    accessKey: process.env.S3_ACCESS_KEY,
    secretKey: process.env.S3_SECRET_KEY,
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    bucket: process.env.STORAGE_BUCKET ?? 'mq-shopping',
    publicUrl: process.env.STORAGE_PUBLIC_URL,
  },
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:3001')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3001',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  /** Order status that counts an F1 toward Seller → Nhà phân phối (default DELIVERED). */
  mlmRankQualifyOrderStatus: process.env.MLM_RANK_QUALIFY_ORDER_STATUS ?? 'DELIVERED',
  /**
   * 32-byte key as hex (64 chars) for AES-256-GCM finance secrets.
   * Dev fallback is insecure — set FINANCE_ENCRYPTION_KEY in production.
   */
  financeEncryptionKey:
    process.env.FINANCE_ENCRYPTION_KEY ??
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  audit: {
    dir: process.env.AUDIT_LOG_DIR ?? 'logs/audit',
    retentionDays: parseInt(process.env.AUDIT_RETENTION_DAYS ?? '30', 10),
  },
});
