import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCipheriv, randomBytes } from 'node:crypto';
import type { Job } from 'bullmq';
import type { CampaignSendJobPayload } from '../src/jobs/campaign-send.js';

vi.mock('../src/config/db.js', () => ({
  db: { query: vi.fn() },
}));

vi.mock('../src/config/redis.js', () => ({
  redis: { publish: vi.fn().mockResolvedValue(1) },
}));

vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn() },
}));

import { db } from '../src/config/db.js';
import nodemailer from 'nodemailer';
import { processCampaignSendJob } from '../src/jobs/campaign-send.js';

const mockDb = db as { query: ReturnType<typeof vi.fn> };
const mockNodemailer = nodemailer as { createTransport: ReturnType<typeof vi.fn> };

function makeJob(data: CampaignSendJobPayload): Job<CampaignSendJobPayload> {
  return { id: 'test-job-1', data } as unknown as Job<CampaignSendJobPayload>;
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
  user: 'sender@example.com',
  password: 'secret',
  tls: false,
};

describe('processCampaignSendJob — resolución de URLs de imágenes (AC-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env['BACKEND_BASE_URL'] = 'http://localhost:3000';
  });

  it('reemplaza src="/uploads/" por URL absoluta antes de sendMail', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    const bodyWithRelativeUrl = '<p>Hola</p><img src="/uploads/campaigns/abc123.png">';

    // campaign query
    mockDb.query
      .mockResolvedValueOnce({ rows: [{ id: 'camp-1', name: 'Test', subject: 'Asunto', body: bodyWithRelativeUrl }] })
      // tenant smtp query
      .mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] })
      // recipients query
      .mockResolvedValueOnce({ rows: [{ email: 'recip@example.com' }] })
      // update sent_at
      .mockResolvedValueOnce({ rows: [] })
      // final count
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      // update campaigns status
      .mockResolvedValueOnce({ rows: [] });

    const mockSendMail = vi.fn().mockResolvedValue({ messageId: 'msg-1' });
    mockNodemailer.createTransport.mockReturnValue({ sendMail: mockSendMail });

    await processCampaignSendJob(makeJob({ tenantId: 'tenant-1', campaignId: 'camp-1' }));

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        html: expect.stringContaining('src="http://localhost:3000/uploads/campaigns/abc123.png"'),
      }),
    );
    expect(mockSendMail).not.toHaveBeenCalledWith(
      expect.objectContaining({
        html: expect.stringContaining('src="/uploads/'),
      }),
    );
  });

  it('no altera body sin imágenes relativas', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    const bodyNoImages = '<p>Solo texto, sin imágenes</p>';

    mockDb.query
      .mockResolvedValueOnce({ rows: [{ id: 'camp-2', name: 'Test', subject: 'Asunto', body: bodyNoImages }] })
      .mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] })
      .mockResolvedValueOnce({ rows: [{ email: 'recip@example.com' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [] });

    const mockSendMail = vi.fn().mockResolvedValue({ messageId: 'msg-2' });
    mockNodemailer.createTransport.mockReturnValue({ sendMail: mockSendMail });

    await processCampaignSendJob(makeJob({ tenantId: 'tenant-1', campaignId: 'camp-2' }));

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({ html: bodyNoImages }),
    );
  });

  it('reemplaza múltiples imágenes relativas en el mismo body', async () => {
    const encrypted = encryptSmtpConfig(validSmtpConfig);
    const bodyMultiple = '<img src="/uploads/campaigns/img1.png"><img src="/uploads/campaigns/img2.jpg">';

    mockDb.query
      .mockResolvedValueOnce({ rows: [{ id: 'camp-3', name: 'Test', subject: 'Asunto', body: bodyMultiple }] })
      .mockResolvedValueOnce({ rows: [{ smtp_config_encrypted: encrypted }] })
      .mockResolvedValueOnce({ rows: [{ email: 'recip@example.com' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '1' }] })
      .mockResolvedValueOnce({ rows: [] });

    const mockSendMail = vi.fn().mockResolvedValue({ messageId: 'msg-3' });
    mockNodemailer.createTransport.mockReturnValue({ sendMail: mockSendMail });

    await processCampaignSendJob(makeJob({ tenantId: 'tenant-1', campaignId: 'camp-3' }));

    const sentHtml: string = mockSendMail.mock.calls[0][0].html;
    expect(sentHtml).toContain('src="http://localhost:3000/uploads/campaigns/img1.png"');
    expect(sentHtml).toContain('src="http://localhost:3000/uploads/campaigns/img2.jpg"');
    expect(sentHtml).not.toContain('src="/uploads/');
  });
});
