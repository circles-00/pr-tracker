import { isStatus } from '../api/http';
import type { ProviderClient } from '../api/provider';
import { bumpHistoryRevision, historyDb } from '../platform/history-db';
import { notifications } from '../platform/notifications';
import { storage } from '../platform/storage';
import {
  DEFAULT_NOTIFY,
  FAILED_PIPELINE_STATUSES,
  FINISHED_STAGES,
  NO_CI_GRACE_MS,
  STALE_AFTER_MS,
} from '../shared/constants';
import { describeWatch } from '../shared/format';
import { capitalize, crKey, PROVIDER_META, pipelineLabel, projectKey, providerOf, shortCrRef } from '../shared/providers';
import { ruleAppliesTo, ruleMatches } from '../shared/rules';
import type { AddResult, RepoConfig, Watch } from '../shared/types';
import { getOrDetectRepoConfig } from './repo-config';
import { createWatch, relatePipeline } from './watch-factory';

const shortSha = (sha?: string): string => sha?.slice(0, 8) ?? '?';

function snippetOf(body: string, maxLen = 120): string {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function terms(watch: Watch) {
  const provider = providerOf(watch);
  return { provider, ...PROVIDER_META[provider], ref: (n: number) => shortCrRef(provider, n) };
}

async function checkOpenThreads(client: ProviderClient, watch: Watch): Promise<void> {
  const { settings, accounts } = await storage.getMany(['settings', 'accounts']);
  if (!settings.notifyNewThreads) return;

  const me = accounts[client.provider]?.me;
  const threads = await client.openThreads(watch.projectId, watch.iid, watch.webUrl);

  for (const thread of threads) {
    if (me && thread.author === me.username) continue;

    const preview = snippetOf(thread.body);
    await notifications.notifyWatch(
      watch,
      'threads',
      `thread-${thread.id}`,
      '💬 New open thread',
      preview ? `@${thread.author}: ${preview}` : `Opened by @${thread.author}`,
      thread.url,
      { severity: 'warning' },
    );
  }
}

async function checkApprovals(client: ProviderClient, watch: Watch): Promise<void> {
  if (watch.sent.includes('approved')) return;

  const settings = await storage.get('settings');
  if (!settings.notifyApprovals) return;

  const approvals = await client.approvals(watch.projectId, watch.iid);
  if (!approvals?.satisfied) return;

  const { cr } = terms(watch);
  const approvers = approvals.approvers.map((name) => `@${name}`);
  const count = `${approvers.length}/${approvals.required}`;
  const byText = approvers.length > 0 ? `Approved by ${approvers.join(', ')} (${count}).` : `${count} approvals reached.`;

  await notifications.notifyWatch(watch, 'approvals', 'approved', `👍 ${cr} approved`, `${byText} Ready to merge.`, watch.webUrl, {
    severity: 'success',
  });
}

async function finishWatch(watch: Watch, pipelineUrl: string): Promise<void> {
  watch.stage = 'done';
  const label = watch.pipeline ? pipelineLabel(providerOf(watch), watch.pipeline) : 'CI';

  await notifications.notifyWatch(
    watch,
    'staging',
    'staging',
    '✅ On staging',
    `${capitalize(label)} passed.`,
    pipelineUrl,
    { severity: 'success' },
  );
}

async function stepOpen(client: ProviderClient, watch: Watch, cfg: RepoConfig): Promise<void> {
  const { cr, ci } = terms(watch);
  const mr = await client.changeRequest(watch.projectId, watch.iid);

  watch.title = mr.title;
  watch.sourceBranch = mr.sourceBranch;
  watch.targetBranch = mr.targetBranch;
  relatePipeline(watch, mr.headPipeline);

  if (mr.state === 'closed') {
    watch.stage = 'closed';
    await notifications.notifyWatch(watch, 'failures', 'closed', `❌ ${cr} closed`, 'Closed without merging.', watch.webUrl, {
      severity: 'error',
    });
    return;
  }

  if (mr.state !== 'merged') {
    const pipeline = await client.headPipeline(watch.projectId, mr);
    relatePipeline(watch, pipeline);

    if (pipeline && FAILED_PIPELINE_STATUSES.has(pipeline.status)) {
      await notifications.notifyWatch(
        watch,
        'failures',
        `mr-pipe-${pipeline.id}-${pipeline.status}`,
        `❌ ${cr} ${ci} failed`,
        `${capitalize(pipelineLabel(client.provider, pipeline))} ${pipeline.status}.`,
        pipeline.webUrl,
        { severity: 'error' },
      );
    }

    await checkOpenThreads(client, watch);
    await checkApprovals(client, watch);
    return;
  }

  watch.mergeSha = mr.mergeSha ?? mr.headSha;
  watch.mergedAt = new Date().toISOString();

  if (cfg.promotion && mr.targetBranch === cfg.promotion.from) {
    watch.stage = 'in_develop';

    const next =
      watch.autoPromote === 'on'
        ? `Opening ${cfg.promotion.from} → ${cfg.promotion.to} with auto-merge…`
        : watch.autoPromote === 'ask'
          ? `Promote to ${cfg.promotion.to}?`
          : `Waiting for someone to promote to ${cfg.promotion.to}.`;

    await notifications.notifyWatch(watch, 'merged', 'merged', `Merged into ${mr.targetBranch}`, next, watch.webUrl, {
      severity: 'info',
      promoteButton: watch.autoPromote === 'ask',
    });
    return;
  }

  if (mr.targetBranch === cfg.deployBranch) {
    watch.stage = 'on_master';
    watch.masterSha = watch.mergeSha;

    await notifications.notifyWatch(
      watch,
      'masterMerged',
      'merged',
      `Merged into ${cfg.deployBranch}`,
      `Waiting for the ${ci}…`,
      watch.webUrl,
      { severity: 'info' },
    );
    return;
  }

  watch.stage = 'done';
  watch.log.push({
    at: new Date().toISOString(),
    text: `Merged into ${mr.targetBranch} (not a staging path, stopped tracking)`,
  });
}

async function stepInDevelop(client: ProviderClient, watch: Watch, cfg: RepoConfig): Promise<void> {
  if (!cfg.promotion) {
    watch.stage = 'on_master';
    watch.masterSha = watch.mergeSha;
    return;
  }

  const mergeSha = watch.mergeSha;
  if (!mergeSha) return;

  const { cr, ci, ref } = terms(watch);
  const promo = cfg.promotion;
  const targetHead = await client.branchHead(watch.projectId, promo.to);

  if (await client.isAncestor(watch.projectId, mergeSha, targetHead)) {
    watch.stage = 'on_master';
    watch.masterSha = targetHead;

    await notifications.notifyWatch(
      watch,
      'masterMerged',
      'master-merged',
      `Merged into ${promo.to}`,
      `Waiting for the ${ci}…`,
      watch.webUrl,
      { severity: 'info' },
    );
    return;
  }

  const [open] = await client.openChangeRequestsBetween(watch.projectId, promo.from, promo.to);

  if (open) {
    if (!(await client.isAncestor(watch.projectId, mergeSha, open.headSha))) return;

    watch.promotion = { iid: open.number, webUrl: open.webUrl, autoMergeSet: open.autoMergeEnabled };
    watch.stage = 'promotion_open';

    await notifications.notifyWatch(
      watch,
      'promotion',
      `promo-${open.number}`,
      `${promo.from} → ${promo.to} ${cr} found`,
      `${ref(open.number)} includes your change.`,
      open.webUrl,
      { severity: 'info' },
    );
    return;
  }

  if (watch.autoPromote !== 'on' && !watch.promoteRequested) return;

  try {
    const created = await client.createChangeRequest(watch.projectId, {
      source: promo.from,
      target: promo.to,
      title: `Merge ${promo.from} into ${promo.to}`,
    });

    client.clearCache();
    watch.promotion = { iid: created.number, webUrl: created.webUrl, autoMergeSet: false };
    watch.stage = 'promotion_open';

    await notifications.notifyWatch(
      watch,
      'promotion',
      `promo-${created.number}`,
      `Opened ${promo.from} → ${promo.to}`,
      `${ref(created.number)} created, enabling auto-merge…`,
      created.webUrl,
      { severity: 'info', action: true },
    );
  } catch (err) {
    // 409 means another promotion MR / PR was opened concurrently; next tick picks it up.
    if (isStatus(err, 409)) return;
    throw err;
  }
}

async function stepPromotionOpen(client: ProviderClient, watch: Watch, cfg: RepoConfig): Promise<void> {
  const promo = watch.promotion;
  if (!promo) {
    watch.stage = 'in_develop';
    return;
  }

  const { cr, ci, ref } = terms(watch);
  const mr = await client.changeRequest(watch.projectId, promo.iid);

  if (mr.state === 'merged') {
    watch.masterSha = mr.mergeSha ?? mr.headSha;
    watch.stage = 'on_master';

    await notifications.notifyWatch(
      watch,
      'masterMerged',
      'master-merged',
      `Merged into ${cfg.deployBranch}`,
      `${ref(mr.number)} merged, waiting for the ${ci}…`,
      mr.webUrl,
      { severity: 'info' },
    );
    return;
  }

  if (mr.state === 'closed') {
    await notifications.notifyWatch(
      watch,
      'failures',
      `promo-closed-${mr.number}`,
      `❌ Promotion ${cr} closed`,
      `${ref(mr.number)} was closed without merging.`,
      mr.webUrl,
      { severity: 'error' },
    );

    watch.promotion = undefined;
    watch.stage = 'in_develop';
    return;
  }

  promo.autoMergeSet = mr.autoMergeEnabled;

  const pipeline = await client.headPipeline(watch.projectId, mr);
  relatePipeline(watch, pipeline);

  if (pipeline && FAILED_PIPELINE_STATUSES.has(pipeline.status)) {
    await notifications.notifyWatch(
      watch,
      'failures',
      `promo-pipe-${pipeline.id}-${pipeline.status}`,
      `❌ Promotion ${ci} failed`,
      `${ref(mr.number)} ${pipelineLabel(client.provider, pipeline)} ${pipeline.status}.`,
      pipeline.webUrl,
      { severity: 'error' },
    );
  }

  const wantsAutoMerge = watch.autoPromote === 'on' || Boolean(watch.promoteRequested);
  if (!wantsAutoMerge || promo.autoMergeSet) return;

  const result = await client.enableAutoMerge(watch.projectId, mr);
  client.clearCache();

  if (result.kind === 'pending') return;

  if (result.kind === 'blocked') {
    promo.blockedReason = result.reason;
    await notifications.notifyWatch(
      watch,
      'failures',
      `blocked-${mr.number}-${result.code}`,
      '⚠️ Auto-merge blocked',
      `${ref(mr.number)} ${result.reason}.`,
      mr.webUrl,
      { severity: 'warning', action: true },
    );
    return;
  }

  promo.autoMergeSet = true;
  promo.blockedReason = undefined;

  await notifications.notifyWatch(
    watch,
    'promotion',
    `automerge-${mr.number}`,
    result.kind === 'merged' ? 'Promotion merged' : 'Auto-merge enabled',
    result.kind === 'merged'
      ? `${ref(mr.number)} was ready and has been merged.`
      : `${ref(mr.number)} will merge when its ${ci} passes.`,
    mr.webUrl,
    { severity: 'info', action: true },
  );
}

async function stepOnMaster(client: ProviderClient, watch: Watch, cfg: RepoConfig): Promise<void> {
  const masterSha = watch.masterSha ?? watch.mergeSha;
  if (!masterSha) return;

  const { ci } = terms(watch);
  const pipe = await client.pipelineForCommit(watch.projectId, cfg.deployBranch, masterSha);

  if (pipe) {
    watch.pipeline = { id: pipe.id, webUrl: pipe.webUrl, status: pipe.status, label: pipe.label };
    relatePipeline(watch, pipe);

    if (pipe.status === 'success') {
      await finishWatch(watch, pipe.webUrl);
      return;
    }

    const label = capitalize(pipelineLabel(client.provider, pipe));

    if (FAILED_PIPELINE_STATUSES.has(pipe.status)) {
      await notifications.notifyWatch(
        watch,
        'failures',
        `master-pipe-${pipe.id}-${pipe.status}`,
        `❌ ${cfg.deployBranch} ${ci} ${pipe.status}`,
        `${label} for ${shortSha(masterSha)}. Still watching in case it's retried.`,
        pipe.webUrl,
        { severity: 'error' },
      );
    } else if (pipe.status === 'manual') {
      await notifications.notifyWatch(
        watch,
        'failures',
        `master-pipe-${pipe.id}-manual`,
        `⏸ ${cfg.deployBranch} ${ci} waiting`,
        `${label} is waiting on a manual step.`,
        pipe.webUrl,
        { severity: 'warning' },
      );
    }
  }

  const latestOk = await client.latestSuccessfulPipeline(watch.projectId, cfg.deployBranch);

  if (
    latestOk &&
    latestOk.id !== pipe?.id &&
    watch.mergeSha &&
    (await client.isAncestor(watch.projectId, watch.mergeSha, latestOk.sha))
  ) {
    watch.pipeline = { id: latestOk.id, webUrl: latestOk.webUrl, status: latestOk.status, label: latestOk.label };
    relatePipeline(watch, latestOk);
    await finishWatch(watch, latestOk.webUrl);
    return;
  }

  // Repos without any CI never report a pipeline; once it has clearly not started, call it shipped.
  const since = Date.parse(watch.mergedAt ?? watch.createdAt);
  if (!pipe && !latestOk && PROVIDER_META[client.provider].finishWithoutCi && Date.now() - since > NO_CI_GRACE_MS) {
    watch.stage = 'done';
    watch.log.push({ at: new Date().toISOString(), text: `No ${ci} ran on ${cfg.deployBranch}; marked as shipped` });
    await notifications.notifyWatch(
      watch,
      'staging',
      'staging',
      `✅ In ${cfg.deployBranch}`,
      `No ${ci} reported for ${cfg.deployBranch}, so this is as far as it goes.`,
      watch.webUrl,
      { severity: 'success' },
    );
  }
}

export async function advanceWatch(client: ProviderClient, watch: Watch): Promise<RepoConfig> {
  const cfg = await getOrDetectRepoConfig(client, watch.projectId, watch.projectPath);

  for (let i = 0; i < 4; i++) {
    const before = watch.stage;

    switch (watch.stage) {
      case 'open':
        await stepOpen(client, watch, cfg);
        break;
      case 'in_develop':
        await stepInDevelop(client, watch, cfg);
        break;
      case 'promotion_open':
        await stepPromotionOpen(client, watch, cfg);
        break;
      case 'on_master':
        await stepOnMaster(client, watch, cfg);
        break;
      default:
        return cfg;
    }

    if (watch.stage === before) break;
  }

  if (watch.stage === 'in_develop' || watch.stage === 'promotion_open' || watch.stage === 'on_master') {
    const referenceTime = watch.mergedAt ?? watch.createdAt;
    if (Date.now() - Date.parse(referenceTime) > STALE_AFTER_MS) {
      watch.stage = 'stale';
      watch.log.push({
        at: new Date().toISOString(),
        text: 'Gave up after 7 days without reaching staging',
      });
    }
  }

  return cfg;
}

export async function catchUpWatch(
  client: ProviderClient,
  watch: Watch,
): Promise<{ finished: boolean; repo?: RepoConfig }> {
  watch.catchingUp = true;
  let repo: RepoConfig | undefined;

  try {
    repo = await advanceWatch(client, watch);
  } finally {
    delete watch.catchingUp;
  }

  const timestamp = new Date().toISOString();
  watch.updatedAt = timestamp;

  if (!FINISHED_STAGES.has(watch.stage)) return { finished: false, repo };

  watch.finishedAt = timestamp;
  return { finished: true, repo };
}

export async function watchMr(client: ProviderClient, projectPath: string, iid: number): Promise<AddResult> {
  const provider = client.provider;
  const project = await client.project(projectPath);
  const mr = await client.changeRequest(project.id, iid);
  const key = crKey(provider, project.id, iid);
  const repoKey = projectKey(provider, project.id);
  const { watches, repos, rules } = await storage.getMany(['watches', 'repos', 'rules']);

  if (watches[key]) {
    watches[key].muted = false;
    await storage.set('watches', watches);
    return {
      key,
      finished: false,
      message: `Already watching. ${describeWatch(watches[key], repos[repoKey])}`,
    };
  }

  const matchedRule = rules.find((r) => r.enabled && ruleAppliesTo(r, provider) && ruleMatches(r, mr, project.path));
  const watch = createWatch(provider, { ...mr, projectId: project.id, projectPath: project.path }, {
    ruleId: null,
    notify: matchedRule?.notify ?? DEFAULT_NOTIFY,
    autoPromote: matchedRule?.autoPromote ?? 'ask',
  });

  await historyDb.table('mrHistory').delete(key);

  let finished = false;
  let repo = repos[repoKey];

  try {
    const res = await catchUpWatch(client, watch);
    finished = res.finished;
    repo = res.repo ?? repo;
  } catch (err) {
    console.warn('[pr-tracker] catch-up failed, will retry on next check', err);
  }

  if (finished) {
    await Promise.all([historyDb.table('mrHistory').put(watch), historyDb.table('seen').put({ key })]);
    await bumpHistoryRevision();
  } else {
    await storage.update('watches', (all) => {
      all[key] = watch;
    });
  }

  return { key, finished, message: describeWatch(watch, repo) };
}
