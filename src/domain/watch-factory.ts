import type { ChangeRequest, Pipeline } from '../api/provider';
import { crKey, type ProviderId } from '../shared/providers';
import type { AutoPromote, NotifyPrefs, Watch } from '../shared/types';

export function createWatch(
  provider: ProviderId,
  cr: ChangeRequest,
  opts: { ruleId: string | null; notify: NotifyPrefs; autoPromote: AutoPromote },
): Watch {
  const timestamp = new Date().toISOString();
  return {
    key: crKey(provider, cr.projectId, cr.number),
    provider,
    projectId: cr.projectId,
    projectPath: cr.projectPath,
    iid: cr.number,
    title: cr.title,
    webUrl: cr.webUrl,
    sourceBranch: cr.sourceBranch,
    targetBranch: cr.targetBranch,
    ruleId: opts.ruleId,
    notify: { ...opts.notify },
    autoPromote: opts.autoPromote,
    muted: false,
    stage: 'open',
    sent: [],
    log: [{ at: timestamp, text: opts.ruleId ? 'Picked up by rule' : 'Watching' }],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function relatePipeline(watch: Watch, pipeline?: Pick<Pipeline, 'id' | 'memberIds'> | null): void {
  if (!pipeline) return;
  watch.relatedPipelines ??= [];

  for (const id of [pipeline.id, ...(pipeline.memberIds ?? [])]) {
    if (!watch.relatedPipelines.includes(id)) watch.relatedPipelines.push(id);
  }
}
