import { PROVIDER_META, providerOf, shortCrRef } from './providers';
import type { NotifySeverity, RepoConfig, Watch } from './types';

export type Tone = '' | 'ok' | 'warn' | 'bad';

export function severityToTone(severity: NotifySeverity): Tone {
  switch (severity) {
    case 'success':
      return 'ok';
    case 'error':
      return 'bad';
    case 'warning':
      return 'warn';
    default:
      return '';
  }
}

/** True when the change goes through the repo's configured promotion (e.g. develop → master). */
export function isPromotionPath(watch: Pick<Watch, 'targetBranch' | 'promotion'>, repo?: RepoConfig): boolean {
  return Boolean(repo?.promotion && (watch.promotion || watch.targetBranch === repo.promotion.from));
}

/**
 * The branch whose CI decides that a change is deployed: the promotion target for promoted changes,
 * otherwise the branch the MR / PR was merged into.
 */
export function deployBranchOf(watch: Pick<Watch, 'targetBranch' | 'promotion'>, repo?: RepoConfig): string {
  return isPromotionPath(watch, repo) ? repo!.promotion!.to : watch.targetBranch;
}

export function stageLabel(watch: Watch, repo?: RepoConfig): string {
  const { cr, ci } = PROVIDER_META[providerOf(watch)];
  const promoFrom = repo?.promotion?.from ?? 'develop';
  const deployBranch = deployBranchOf(watch, repo);

  switch (watch.stage) {
    case 'open':
      return 'waiting for merge';
    case 'in_develop':
      return `in ${promoFrom}`;
    case 'promotion_open':
      return `promotion ${cr} open`;
    case 'on_master':
      return `${deployBranch} ${ci}`;
    case 'done':
      return 'deployed';
    case 'closed':
      return 'closed';
    case 'stale':
      return 'stale';
  }
}

export function stageText(watch: Watch, repo?: RepoConfig): { text: string; tone: Tone } {
  const { cr, ci } = PROVIDER_META[providerOf(watch)];
  const promoFrom = repo?.promotion?.from ?? 'develop';
  const deployBranch = deployBranchOf(watch, repo);

  switch (watch.stage) {
    case 'open':
      return { text: 'Waiting for merge', tone: '' };

    case 'in_develop':
      if (watch.autoPromote === 'off' && !watch.promoteRequested) {
        return { text: `In ${promoFrom} · waiting for promotion`, tone: '' };
      }

      if (watch.autoPromote === 'ask' && !watch.promoteRequested) {
        return { text: `In ${promoFrom} · promote?`, tone: 'warn' };
      }

      return { text: `In ${promoFrom} · promoting…`, tone: '' };

    case 'promotion_open':
      if (watch.promotion?.blockedReason) {
        return { text: `Promotion blocked: ${watch.promotion.blockedReason}`, tone: 'bad' };
      }

      return {
        text: watch.promotion?.autoMergeSet ? `Promotion ${cr} · auto-merge on` : `Promotion ${cr} open`,
        tone: '',
      };

    case 'on_master': {
      const status = watch.pipeline?.status;
      if (status === 'failed' || status === 'canceled') {
        return { text: `${deployBranch} ${ci} ${status}`, tone: 'bad' };
      }

      return {
        text: status ? `On ${deployBranch} · ${ci} ${status}` : `On ${deployBranch} · waiting for ${ci}`,
        tone: 'ok',
      };
    }

    case 'done':
      return { text: 'Deployed', tone: 'ok' };
    case 'closed':
      return { text: 'Closed', tone: 'bad' };
    case 'stale':
      return { text: 'Gave up', tone: 'warn' };
  }
}

export function describeWatch(watch: Watch, repo?: RepoConfig): string {
  const provider = providerOf(watch);
  const { cr, ci } = PROVIDER_META[provider];
  const promoFrom = repo?.promotion?.from ?? 'develop';
  const promoTo = repo?.promotion?.to ?? repo?.deployBranch ?? 'master';
  const deployBranch = deployBranchOf(watch, repo);

  switch (watch.stage) {
    case 'open':
      return 'Watching. You’ll be notified at each stage.';

    case 'in_develop':
      if (watch.autoPromote === 'on' || watch.promoteRequested) {
        return `Already merged into ${promoFrom}. Promoting to ${promoTo}…`;
      }

      if (watch.autoPromote === 'ask') {
        return `Already merged into ${promoFrom}. Use “Promote now” in the popup when ready.`;
      }

      return `Already merged into ${promoFrom}. Watching for promotion.`;

    case 'promotion_open':
      return `Already merged into ${promoFrom}, in promotion ${cr} ${shortCrRef(provider, watch.promotion?.iid ?? 0)}. Watching.`;

    case 'on_master':
      return watch.pipeline
        ? `Already in ${deployBranch}, ${watch.pipeline.label ?? `${ci} #${watch.pipeline.id}`} ${watch.pipeline.status}. Watching.`
        : `Already in ${deployBranch}. Waiting for the ${ci}.`;

    case 'done':
      return `✅ Already deployed from ${deployBranch}, added to history.`;
    case 'closed':
      return `This ${cr} is closed, added to history.`;
    case 'stale':
      return 'Merged over a week ago and never deployed, added to history.';
  }
}

export function timeAgo(iso?: string): string {
  if (!iso) return '';

  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;

  return `${Math.round(seconds / 86400)}d ago`;
}
