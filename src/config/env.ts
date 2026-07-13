const requireEnv = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
};

export const env = {
  databaseUrl: requireEnv('DATABASE_URL'),
  redisUrl: process.env['REDIS_URL'] ?? 'redis://localhost:6379',
  smtpEncryptionKey: requireEnv('SMTP_ENCRYPTION_KEY'),
  backendBaseUrl: requireEnv('BACKEND_BASE_URL'),
} as const;
