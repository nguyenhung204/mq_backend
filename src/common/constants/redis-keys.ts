export const RedisKeys = {
  registerOtp: (email: string) => `otp:register:${email.toLowerCase()}`,
  passwordResetOtp: (email: string) => `otp:password-reset:${email.toLowerCase()}`,
  emailChangeOtp: (userId: string) => `otp:email-change:${userId}`,
  walletPinOtp: (userId: string) => `otp:wallet-pin:${userId}`,
  refreshToken: (jti: string) => `refresh:${jti}`,
  userRefreshSet: (userId: string) => `refresh:user:${userId}`,
  /**
   * Scoped per actor + route so keys cannot be replayed across users/endpoints.
   * `clientKey` is the raw Idempotency-Key header value.
   */
  idempotency: (
    userId: string,
    method: string,
    path: string,
    clientKey: string,
  ) => `idempotency:${userId}:${method.toUpperCase()}:${path}:${clientKey}`,
  maintenanceWrites: 'maintenance:writes',
  /** Public banner list cache, keyed by language (VI/EN). */
  publicBanners: (lang: string) => `public:banners:${lang.toUpperCase()}`,
} as const;
