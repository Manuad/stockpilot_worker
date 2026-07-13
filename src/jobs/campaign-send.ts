import { createDecipheriv } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { Job } from 'bullmq';
import { db, env, redis } from '../config/index.js';

export interface CampaignSendJobPayload {
  tenantId: string;
  campaignId: string;
}

interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  tls: boolean;
}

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

async function publishSseEvent(tenantId: string, payload: object): Promise<void> {
  try {
    await redis.publish(`sse:${tenantId}`, JSON.stringify(payload));
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', message: 'SSE publish failed', tenantId, error: String(err) }));
  }
}

async function markFailed(tenantId: string, campaignId: string, campaignName: string, errorMessage: string): Promise<void> {
  await db.query(
    `UPDATE campaigns SET status = 'failed', updated_at = NOW() WHERE tenant_id = $1 AND id = $2`,
    [tenantId, campaignId],
  );
  await publishSseEvent(tenantId, { type: 'campaign_sent', campaignId, campaignName, status: 'failed', errorMessage });
}

export async function processCampaignSendJob(job: Job<CampaignSendJobPayload>): Promise<void> {
  const { tenantId, campaignId } = job.data;
  let campaignName = '';

  try {
    // Load campaign
    const campaignResult = await db.query<Record<string, unknown>>(
      'SELECT id, name, subject, body FROM campaigns WHERE tenant_id = $1 AND id = $2',
      [tenantId, campaignId],
    );
    const campaign = campaignResult.rows[0];
    if (!campaign) {
      console.error(JSON.stringify({ level: 'error', message: 'Campaign not found in worker', tenantId, campaignId }));
      return;
    }

    campaignName = campaign['name'] as string;
    const subject = campaign['subject'] as string;
    const body = campaign['body'] as string;

    // Load SMTP config
    const tenantResult = await db.query<{ smtp_config_encrypted: string | null }>(
      'SELECT smtp_config_encrypted FROM tenants WHERE id = $1',
      [tenantId],
    );
    const encrypted = tenantResult.rows[0]?.smtp_config_encrypted ?? null;

    if (!encrypted) {
      console.log(JSON.stringify({ level: 'warn', message: 'SMTP not configured for tenant', tenantId, campaignId }));
      await markFailed(tenantId, campaignId, campaignName, 'El servidor de correo no está configurado. Ve a Configuración → Correo para habilitarlo.');
      return;
    }

    // Load only pending recipients — idempotent on BullMQ retry after partial failure
    const recipientsResult = await db.query<{ email: string }>(
      'SELECT email FROM campaign_recipients WHERE campaign_id = $1 AND sent_at IS NULL',
      [campaignId],
    );
    const recipients = recipientsResult.rows;

    if (recipients.length === 0) {
      // All already sent — possible on retry after a complete-but-unacknowledged run
      const sentCountResult = await db.query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM campaign_recipients WHERE campaign_id = $1 AND sent_at IS NOT NULL',
        [campaignId],
      );
      const alreadySent = parseInt(sentCountResult.rows[0]?.count ?? '0', 10);
      if (alreadySent > 0) {
        await db.query(
          `UPDATE campaigns SET status = 'sent', sent_at = NOW(), recipient_count = $3, updated_at = NOW()
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, campaignId, alreadySent],
        );
        await publishSseEvent(tenantId, { type: 'campaign_sent', campaignId, campaignName, status: 'sent', recipientCount: alreadySent });
        return;
      }
      await markFailed(tenantId, campaignId, campaignName, 'No hay destinatarios para esta campaña.');
      return;
    }

    // Send emails
    const smtpConfig = decryptSmtpConfig(encrypted);
    const transporter = nodemailer.createTransport({
      host: smtpConfig.host,
      port: smtpConfig.port,
      secure: smtpConfig.tls,
      auth: { user: smtpConfig.user, pass: smtpConfig.password },
    });

    const resolvedBody = body.replace(/src="\/uploads\//g, `src="${env.backendBaseUrl}/uploads/`);

    for (const recipient of recipients) {
      try {
        await transporter.sendMail({ from: smtpConfig.user, to: recipient.email, subject, html: resolvedBody });
        await db.query(
          `UPDATE campaign_recipients SET sent_at = NOW() WHERE campaign_id = $1 AND email = $2`,
          [campaignId, recipient.email],
        );
      } catch (err) {
        console.error(JSON.stringify({
          level: 'error',
          message: 'Failed to send email to recipient',
          tenantId,
          campaignId,
          email: recipient.email,
          error: String(err),
        }));
      }
    }

    // Count actual sent rows — covers partial retries where successCount local would start at 0
    const finalCountResult = await db.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM campaign_recipients WHERE campaign_id = $1 AND sent_at IS NOT NULL',
      [campaignId],
    );
    const successCount = parseInt(finalCountResult.rows[0]?.count ?? '0', 10);

    if (successCount === 0) {
      await markFailed(tenantId, campaignId, campaignName, 'No se pudo enviar la campaña. Revisa la conexión e inténtalo de nuevo.');
      return;
    }

    await db.query(
      `UPDATE campaigns SET status = 'sent', sent_at = NOW(), recipient_count = $3, updated_at = NOW()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, campaignId, successCount],
    );

    await publishSseEvent(tenantId, { type: 'campaign_sent', campaignId, campaignName, status: 'sent', recipientCount: successCount });

    console.log(JSON.stringify({ level: 'info', message: 'Campaign sent', tenantId, campaignId, successCount }));

  } catch (err) {
    // Fatal error (e.g. SMTP decrypt failure, DB unreachable) — mark failed so campaign doesn't stay stuck in 'sending'
    console.error(JSON.stringify({ level: 'error', message: 'Fatal error in campaign-send job', tenantId, campaignId, error: String(err) }));
    try {
      await markFailed(tenantId, campaignId, campaignName, 'Error interno al procesar el envío. Inténtalo de nuevo.');
    } catch {
      // If markFailed also fails, nothing else we can do — BullMQ will retry the job
    }
    throw err; // Re-throw so BullMQ registers the job as failed and applies retry/backoff
  }
}
