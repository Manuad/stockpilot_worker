import { Worker, Queue } from 'bullmq';
import { redis, db, env } from './config/index.js';
import { processEmailJob } from './jobs/email-send.js';
import { processCampaignSendJob } from './jobs/campaign-send.js';
import { processBimonthlyResetJob } from './jobs/bimonthly-reset.js';

const emailWorker = new Worker('email-queue', processEmailJob, {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
  concurrency: 5,
});

const campaignWorker = new Worker('campaign-queue', processCampaignSendJob, {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
  concurrency: 2,
});

const bimonthlyResetWorker = new Worker('bimonthly-reset-queue', processBimonthlyResetJob, {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
  concurrency: 1,
});

// Programar el reset bimestral: 1 enero, 1 marzo, 1 mayo, 1 julio, 1 septiembre, 1 noviembre
const bimonthlyResetQueue = new Queue('bimonthly-reset-queue', {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
});
await bimonthlyResetQueue.upsertJobScheduler(
  'bimonthly-reset-scheduler',
  { pattern: '0 0 1 1,3,5,7,9,11 *' },
  { name: 'bimonthly-reset', data: {} },
);

emailWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'Email job completed', jobId: job.id }));
});

emailWorker.on('failed', (job, err) => {
  console.error(JSON.stringify({
    level: 'error',
    message: 'Email job failed',
    tenantId: job?.data.tenantId,
    jobId: job?.id,
    error: err.message,
  }));
});

campaignWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'Campaign job completed', jobId: job.id }));
});

campaignWorker.on('failed', (job, err) => {
  console.error(JSON.stringify({
    level: 'error',
    message: 'Campaign job failed',
    tenantId: job?.data.tenantId,
    jobId: job?.id,
    error: err.message,
  }));
});

bimonthlyResetWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'Bimonthly reset job completed', jobId: job.id }));
});

bimonthlyResetWorker.on('failed', (job, err) => {
  console.error(JSON.stringify({
    level: 'error',
    message: 'Bimonthly reset job failed',
    jobId: job?.id,
    error: err.message,
  }));
});

console.log(JSON.stringify({ level: 'info', message: 'Worker started — listening on email-queue, campaign-queue and bimonthly-reset-queue' }));

async function shutdown(): Promise<void> {
  await emailWorker.close();
  await campaignWorker.close();
  await bimonthlyResetWorker.close();
  await bimonthlyResetQueue.close();
  await redis.quit();
  db.end();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
