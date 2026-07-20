export const RedisKeys = {
  registerOtp: (email: string) => `otp:register:${email.toLowerCase()}`,
  passwordResetOtp: (email: string) => `otp:password-reset:${email.toLowerCase()}`,
  emailChangeOtp: (userId: string) => `otp:email-change:${userId}`,
  refreshToken: (jti: string) => `refresh:${jti}`,
  userRefreshSet: (userId: string) => `refresh:user:${userId}`,
} as const;
