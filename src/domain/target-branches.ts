import type { ProviderClient, RecentChange } from '../api/provider';
import type { TargetBranchStats } from '../shared/types';

const SAMPLE_SIZE = 50;
/** Suggest the fewest branches that together cover this share of recent MRs / PRs. */
const COVERAGE = 0.8;
const MAX_SUGGESTED = 3;

export function rankTargetBranches(changes: RecentChange[]): TargetBranchStats {
  const byBranch = new Map<string, { branch: string; count: number; latest: string }>();

  for (const change of changes) {
    const entry = byBranch.get(change.targetBranch) ?? { branch: change.targetBranch, count: 0, latest: '' };
    entry.count += 1;
    if (change.createdAt > entry.latest) entry.latest = change.createdAt;
    byBranch.set(change.targetBranch, entry);
  }

  // Most used first; ties go to the branch used most recently.
  const ranked = [...byBranch.values()].sort((a, b) => b.count - a.count || b.latest.localeCompare(a.latest));

  const suggested: string[] = [];
  let covered = 0;
  for (const { branch, count } of ranked) {
    if (suggested.length >= MAX_SUGGESTED || covered >= changes.length * COVERAGE) break;
    suggested.push(branch);
    covered += count;
  }

  return { sample: changes.length, ranked: ranked.map(({ branch, count }) => ({ branch, count })), suggested };
}

/** Looks at the author's recent MRs / PRs on every given provider and ranks their target branches. */
export async function detectTargetBranches(
  sources: { client: ProviderClient; username: string }[],
): Promise<TargetBranchStats> {
  const results = await Promise.all(
    sources.map(({ client, username }) =>
      client.recentChangeRequests(username, SAMPLE_SIZE).catch((err: unknown) => {
        console.warn(`[pr-tracker] could not read recent ${client.provider} changes`, err);
        return [];
      }),
    ),
  );

  return rankTargetBranches(results.flat());
}
