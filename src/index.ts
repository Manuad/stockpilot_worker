import { Worker } from 'bullmq';
import { redis, db, env } from './config/index.js';
import { processEmailJob } from './jobs/email-send.js';
import { processCampaignSendJob } from './jobs/campaign-send.js';

const emailWorker = new Worker('email-queue', processEmailJob, {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
  concurrency: 5,
});

const campaignWorker = new Worker('campaign-queue', processCampaignSendJob, {
  connection: { url: env.redisUrl, maxRetriesPerRequest: null, lazyConnect: true },
  concurrency: 2,
});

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

console.log(JSON.stringify({ level: 'info', message: 'Worker started — listening on email-queue and campaign-queue' }));

async function shutdown(): Promise<void> {
  await emailWorker.close();
  await campaignWorker.close();
  await redis.quit();
  db.end();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
