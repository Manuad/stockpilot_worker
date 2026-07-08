import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCipheriv, randomBytes } from 'node:crypto';
import type { Job } from 'bullmq';
import type { EmailJobPayload } from '../src/jobs/email-send.js';

// Mock config/db before importing email-send so the module uses the mock
vi.mock('../src/config/db.js', () => ({
  db: {
    query: vi.fn(),
  },
}));

// Mock nodemailer before importing email-send
vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

import { db } from '../src/config/db.js';
import nodemailer from 'nodemailer';
import { processEmailJob } from '../src/jobs/email-send.js';

const mockDb = db as { query: ReturnType<typeof vi.fn> };
const mockNodemailer = nodemailer as { createTransport: ReturnType<typeof vi.fn> };

function makeJob(data: EmailJobPayload): Job<EmailJobPayload> {
  return { id: 'test-job-1', data } as unknown as Job<EmailJobPayload>;
}

function encryptSmtpConfig(config: object): string {
  const key = Buffer.from('0c9f6ae66d11efb17eae1955d28624ddda32556f5e0fab31b6d1c5303353b2a8', 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const payload = Buffer.from(JSON.stringify(config));
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

const validSmtpConfig = {
  host: 'smtp.example.com',
  port: 587,
  user: 'user@example.com',
  password: 'secret',
  tls: false,
};

describe('processEmailJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('descarta silenciosamente cuando IMAP no está configurado (AC-3)', async () => {
    mockDb.query.mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: null }] });
    const consoleSpy = vi.spyOn(console, 'log');

    const job = makeJob({ tenantId: 'tenant-1', to: 'to@example.com', subject: 'Test', body: '<p>body</p>' });
    await processEmailJob(job);

    expect(mockNodemailer.createTransport).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('IMAP not configured for tenant'),
    );
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('"level":"warn"'));
  });

  it('lanza error cuando SMTP falla para que BullMQ reintente (AC-1)', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    mockDb.query.mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] });

    const mockSendMail = vi.fn().mockRejectedValueOnce(new Error('SMTP connection refused'));
    mockNodemailer.createTransport.mockReturnValueOnce({ sendMail: mockSendMail });

    const job = makeJob({ tenantId: 'tenant-1', to: 'to@example.com', subject: 'Test', body: '<p>body</p>' });

    await expect(processEmailJob(job)).rejects.toThrow('SMTP connection refused');
  });

  it('envía correo y loguea info cuando SMTP tiene éxito (AC-1, AC-2)', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    mockDb.query.mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] });

    const mockSendMail = vi.fn().mockResolvedValueOnce({ messageId: 'msg-1' });
    mockNodemailer.createTransport.mockReturnValueOnce({ sendMail: mockSendMail });

    const consoleSpy = vi.spyOn(console, 'log');
    const job = makeJob({ tenantId: 'tenant-1', to: 'to@example.com', subject: 'Test', body: '<p>body</p>' });

    await processEmailJob(job);

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'to@example.com', subject: 'Test' }),
    );
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('"level":"info"'));
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Email sent'));
  });

  it('maneja payload con to vacío sin crash del worker (AC-3)', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    mockDb.query.mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] });

    const mockSendMail = vi.fn().mockRejectedValueOnce(new Error('No recipients defined'));
    mockNodemailer.createTransport.mockReturnValueOnce({ sendMail: mockSendMail });

    const job = makeJob({ tenantId: 'tenant-1', to: '', subject: 'Test', body: '<p>body</p>' });

    // Empty `to` causes sendMail to fail — BullMQ will catch the thrown error and retry
    await expect(processEmailJob(job)).rejects.toThrow('No recipients defined');
  });
});
