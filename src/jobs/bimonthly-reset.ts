import type { Job } from 'bullmq';
import { db } from '../config/index.js';

export interface BimonthlyResetJobPayload {
  tenantId?: string;
}

export async function processBimonthlyResetJob(job: Job<BimonthlyResetJobPayload>): Promise<void> {
  const { tenantId } = job.data;

  if (tenantId) {
    await db.query(
      'UPDATE external_clients SET bimonthly_consumption = 0, updated_at = NOW() WHERE tenant_id = $1',
      [tenantId],
    );
    console.log(JSON.stringify({
      level: 'info',
      message: 'Bimonthly consumption reset',
      jobId: job.id,
      tenantId,
    }));
  } else {
    const result = await db.query<{ count: string }>(
      "UPDATE external_clients SET bimonthly_consumption = 0, updated_at = NOW() WHERE bimonthly_consumption > 0 RETURNING id",
      [],
    );
    console.log(JSON.stringify({
      level: 'info',
      message: 'Bimonthly consumption reset for all tenants',
      jobId: job.id,
      rowsUpdated: result.rows.length,
    }));
  }
}
