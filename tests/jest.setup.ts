process.env.NODE_ENV = 'test';
process.env.OTP_FAST_HASH = '1';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-min-32-characters!!';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-min-32-characters!';
process.env.PERSISTENCE_MODE = process.env.PERSISTENCE_MODE ?? 'memory';
process.env.REDIS_BACKEND = process.env.REDIS_BACKEND ?? 'memory';
process.env.QUEUE_BACKEND = process.env.QUEUE_BACKEND ?? 'memory';
