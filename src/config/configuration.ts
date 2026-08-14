const INSECURE_DEV_FINANCE_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function isProductionEnv(nodeEnv: string): boolean {
  return nodeEnv === 'production';
}

function requiredInProduction(
  name: string,
  value: string | undefined,
  nodeEnv: string,
  devFallback?: string,
): string {
  const trimmed = value?.trim();
  if (trimmed) {
    return trimmed;
  }
  if (isProductionEnv(nodeEnv)) {
    throw new Error(`${name} must be set when NODE_ENV=production`);
  }
  if (devFallback !== undefined) {
    return devFallback;
  }
  throw new Error(`${name} is required`);
}

function rejectWeakJwtSecret(
  name: string,
  value: string | undefined,
  production: boolean,
): string | undefined {
  if (!production) {
    return value;
  }
  const trimmed = value?.trim() ?? '';
  if (trimmed.length < 32 || /change-me/i.test(trimmed)) {
    throw new Error(
      `${name} is too weak for production (min 32 chars, no placeholders)`,
    );
  }
  return trimmed;
}

function parseCookieSecure(nodeEnv: string): boolean {
  const raw = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (raw === 'true' || raw === '1') {
    return true;
  }
  if (raw === 'false' || raw === '0') {
    return false;
  }
  return isProductionEnv(nodeEnv);
}

export default () => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const production = isProductionEnv(nodeEnv);

  const financeEncryptionKey = requiredInProduction(
    'FINANCE_ENCRYPTION_KEY',
    process.env.FINANCE_ENCRYPTION_KEY,
    nodeEnv,
    INSECURE_DEV_FINANCE_KEY,
  );
  if (production && financeEncryptionKey === INSECURE_DEV_FINANCE_KEY) {
    throw new Error(
      'FINANCE_ENCRYPTION_KEY must not use the insecure development fallback in production',
    );
  }

  const corsOrigins = requiredInProduction(
    'CORS_ORIGINS',
    process.env.CORS_ORIGINS,
    nodeEnv,
    'http://localhost:3001',
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (production && corsOrigins.length === 0) {
    throw new Error('CORS_ORIGINS must list at least one origin in production');
  }

  return {
    nodeEnv,
    port: parseInt(process.env.PORT ?? '3000', 10),
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: requiredInProduction(
      'REDIS_URL',
      process.env.REDIS_URL,
      nodeEnv,
      'redis://localhost:6379',
    ),
    typeormSync: process.env.TYPEORM_SYNC === 'true',
    jwt: {
      accessSecret: rejectWeakJwtSecret(
        'JWT_ACCESS_SECRET',
        production
          ? requiredInProduction(
              'JWT_ACCESS_SECRET',
              process.env.JWT_ACCESS_SECRET,
              nodeEnv,
            )
          : process.env.JWT_ACCESS_SECRET,
        production,
      ),
      refreshSecret: rejectWeakJwtSecret(
        'JWT_REFRESH_SECRET',
        production
          ? requiredInProduction(
              'JWT_REFRESH_SECRET',
              process.env.JWT_REFRESH_SECRET,
              nodeEnv,
            )
          : process.env.JWT_REFRESH_SECRET,
        production,
      ),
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
    corsOrigins,
    frontendUrl: requiredInProduction(
      'FRONTEND_URL',
      process.env.FRONTEND_URL,
      nodeEnv,
      'http://localhost:3001',
    ),
    cookieSecure: parseCookieSecure(nodeEnv),
    /** e.g. `.mqplaza.com` so shop + api share httpOnly cookies. Empty = host-only. */
    cookieDomain: process.env.COOKIE_DOMAIN?.trim() || undefined,
    enableSwagger:
      process.env.ENABLE_SWAGGER === 'true' ||
      (!production && process.env.ENABLE_SWAGGER !== 'false'),
    logLevel: process.env.LOG_LEVEL ?? 'info',
    /** Order status that counts an F1 toward Seller → Nhà phân phối (default DELIVERED). */
    mlmRankQualifyOrderStatus:
      process.env.MLM_RANK_QUALIFY_ORDER_STATUS ?? 'DELIVERED',
    financeEncryptionKey,
  };
};
