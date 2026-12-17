import { AuthMissingError } from '../api/http';
import type { ProviderClient } from '../api/provider';
import { bumpHistoryRevision, historyDb } from '../platform/history-db';
import { notifications } from '../platform/notifications';
import { storage } from '../platform/storage';
import { FINISHED_PIPELINE_STATUSES } from '../shared/constants';
import { pipelineKey, providerOf } from '../shared/providers';
import type { AddResult, PipelineWatch } from '../shared/types';

function doneText(noun: string, status: string): string {
  switch (status) {
    case 'success':
      return `✅ ${noun} already passed`;
    case 'failed':
      return `❌ ${noun} already failed`;
    default:
      return `${noun} was already ${status}`;
  }
}

export async function watchPipeline(client: ProviderClient, projectPath: string, pipelineId: number): Promise<AddResult> {
  const provider = client.provider;
  const noun = provider === 'github' ? 'Run' : 'Pipeline';
  const project = await client.project(projectPath);
  const key = pipelineKey(provider, project.id, pipelineId);
  const all = await storage.get('pipelineWatches');

  if (all[key]) {
    all[key].muted = false;
    await storage.set('pipelineWatches', all);
    return { key, finished: false, message: `Already watching, ${noun.toLowerCase()} is ${all[key].status}.` };
  }

  const pipeline = await client.pipeline(project.id, pipelineId);
  const title = pipeline.title ?? (await client.commitTitle(project.id, pipeline.sha).catch(() => null));
  const timestamp = new Date().toISOString();

  const watch: PipelineWatch = {
    key,
    provider,
    projectId: project.id,
    projectPath: project.path,
    pipelineId,
    label: pipeline.label,
    ref: pipeline.ref,
    sha: pipeline.sha,
    title: title ?? pipeline.ref,
    webUrl: pipeline.webUrl,
    status: pipeline.status,
    muted: false,
    sent: pipeline.status === 'manual' || FINISHED_PIPELINE_STATUSES.has(pipeline.status) ? [pipeline.status] : [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const historyTable = historyDb.table('pipelineHistory');
  await historyTable.delete(key);

  if (FINISHED_PIPELINE_STATUSES.has(pipeline.status)) {
    if (pipeline.status === 'failed') {
      watch.failedJobs = await client.failedJobs(project.id, pipelineId).catch(() => []);
    }

    watch.finishedAt = timestamp;
    await historyTable.put(watch);
    await bumpHistoryRevision();

    const jobs = watch.failedJobs?.length ? ` (${watch.failedJobs.join(', ')})` : '';
    return { key, finished: true, message: `${doneText(noun, pipeline.status)}${jobs}, added to history.` };
  }

  all[key] = watch;
  await storage.set('pipelineWatches', all);

  return {
    key,
    finished: false,
    message:
      pipeline.status === 'manual'
        ? `Watching. The ${noun.toLowerCase()} is waiting on a manual step.`
        : `Watching. ${noun} is ${pipeline.status}.`,
  };
}

async function advancePipeline(client: ProviderClient, watch: PipelineWatch): Promise<void> {
  const noun = client.provider === 'github' ? 'Run' : 'Pipeline';
  const pipeline = await client.pipeline(watch.projectId, watch.pipelineId);
  watch.status = pipeline.status;

  if (pipeline.status === 'success') {
    await notifications.notifyPipeline(watch, 'success', `✅ ${noun} passed`, watch.title, 'success');
    return;
  }

  if (pipeline.status === 'failed') {
    watch.failedJobs = await client.failedJobs(watch.projectId, watch.pipelineId).catch(() => []);

    await notifications.notifyPipeline(
      watch,
      'failed',
      `❌ ${noun} failed`,
      watch.failedJobs.length ? `Failed: ${watch.failedJobs.join(', ')}` : watch.title,
      'error',
    );
    return;
  }

  if (pipeline.status === 'canceled' || pipeline.status === 'skipped') {
    await notifications.notifyPipeline(watch, pipeline.status, `⚪ ${noun} ${pipeline.status}`, watch.title, 'warning');
    return;
  }

  if (pipeline.status === 'manual') {
    await notifications.notifyPipeline(watch, 'manual', `⏸ ${noun} waiting`, 'Waiting on a manual step.', 'warning');
  }
}

export async function tickPipelines(client: ProviderClient): Promise<void> {
  const all = await storage.get('pipelineWatches');
  const finished: PipelineWatch[] = [];

  for (const watch of Object.values(all)) {
    if (providerOf(watch) !== client.provider) continue;

    try {
      await advancePipeline(client, watch);
      watch.updatedAt = new Date().toISOString();
    } catch (err) {
      console.warn(`[pr-tracker] pipeline ${watch.key} failed`, err);
      if (err instanceof AuthMissingError) break;
    }

    if (FINISHED_PIPELINE_STATUSES.has(watch.status)) {
      watch.finishedAt = new Date().toISOString();
      finished.push(watch);
      delete all[watch.key];
    }
  }

  await storage.set('pipelineWatches', all);

  if (finished.length) {
    await historyDb.table('pipelineHistory').putMany(finished);
    await bumpHistoryRevision();
  }
}
