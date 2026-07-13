import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    env: {
      DATABASE_URL: 'postgresql://localhost:5432/stockpilot_test',
      SMTP_ENCRYPTION_KEY: '0c9f6ae66d11efb17eae1955d28624ddda32556f5e0fab31b6d1c5303353b2a8',
      REDIS_URL: 'redis://localhost:6379',
      BACKEND_BASE_URL: 'http://localhost:3000',
    },
  },
});
