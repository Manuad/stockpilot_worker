import { createDecipheriv } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { Job } from 'bullmq';
import { db, env } from '../config/index.js';

export interface EmailJobPayload {
  tenantId: string;
  to: string;
  subject: string;
  body: string;
  orderId?: string;
}

interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  tls: boolean;
}

// Copied from backend/src/services/imap-settings.service.ts — decrypts AES-256-GCM ciphertext
function decryptSmtpConfig(ciphertext: string): SmtpConfig {
  const key = Buffer.from(env.smtpEncryptionKey, 'hex');
  const buf = Buffer.from(ciphertext, 'base64');
  const iv = buf.subarray(0, 12);
  const authTag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString()) as SmtpConfig;
}

export async function processEmailJob(job: Job<EmailJobPayload>): Promise<void> {
  const { tenantId, to, subject, body } = job.data;

  const result = await db.query<{ smtp_config_encrypted: string | null }>(
    'SELECT smtp_config_encrypted FROM tenants WHERE id = $1',
    [tenantId],
  );
  const encrypted = result.rows[0]?.smtp_config_encrypted ?? null;

  if (!encrypted) {
    console.log(JSON.stringify({ level: 'warn', message: 'IMAP not configured for tenant', tenant_id: tenantId }));
    return;
  }

  const config = decryptSmtpConfig(encrypted);
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.tls,
    auth: { user: config.user, pass: config.password },
  });

  await transporter.sendMail({ from: config.user, to, subject, html: body });

  console.log(JSON.stringify({ level: 'info', message: 'Email sent', tenantId, jobId: job.id, to }));
}
