import type { ChangeRequest, ChangeRequestHit, ProviderClient } from '../api/provider';
import { historyDb } from '../platform/history-db';
import { storage } from '../platform/storage';
import { STALE_AFTER_MS } from '../shared/constants';
import { crKey } from '../shared/providers';
import { ruleAppliesTo, ruleMatches, ruleMatchesRepo } from '../shared/rules';
import type { Me, Watch } from '../shared/types';
import { getOrDetectRepoConfig, repoAllowsTarget } from './repo-config';
import { createWatch } from './watch-factory';

/** GitHub search hits carry no branches, so fetch the full change request when a hit needs them. */
async function hydrate(client: ProviderClient, hit: ChangeRequestHit): Promise<ChangeRequest> {
  if (hit.targetBranch !== undefined && hit.webUrl && hit.title !== undefined && hit.headSha !== undefined) {
    return hit as ChangeRequest;
  }
  return client.changeRequest(hit.projectId, hit.number);
}

export async function discoverMrs(client: ProviderClient, me: Me, watches: Record<string, Watch>): Promise<void> {
  const provider = client.provider;
  const { rules: allRules, lastDiscovery: discoveryTimes } = await storage.getMany(['rules', 'lastDiscovery']);
  const rules = allRules.filter((r) => r.enabled && ruleAppliesTo(r, provider));
  if (!rules.length) return;

  const lastDiscovery = discoveryTimes[provider];
  const seenTable = historyDb.table('seen');
  const historyTable = historyDb.table('mrHistory');
  const newlySeen: { key: string }[] = [];
  const startedAt = new Date().toISOString();

  for (const rule of rules) {
    const authors = [
      ...new Set(rule.authors.map((a) => (a.trim() === 'me' ? me.username : a.trim())).filter(Boolean)),
    ];

    for (const author of authors) {
      const since =
        lastDiscovery && lastDiscovery > rule.createdAt
          ? new Date(Date.parse(lastDiscovery) - 10 * 60_000).toISOString()
          : undefined;

      let hits: ChangeRequestHit[];
      try {
        const queries = [client.searchChangeRequests({ author, createdAfter: rule.createdAt, updatedAfter: since })];

        // First sync for this provider: also pick up MRs / PRs that were already open.
        if (!lastDiscovery) {
          const openSince = new Date(Date.now() - STALE_AFTER_MS).toISOString();
          queries.push(client.searchChangeRequests({ author, openOnly: true, updatedAfter: openSince }));
        }

        hits = (await Promise.all(queries)).flat();
      } catch (err) {
        // An author name from another provider may not exist here; keep going with the rest.
        console.warn(`[pr-tracker] ${provider} search for ${author} failed`, err);
        continue;
      }

      const unique = new Map<string, ChangeRequestHit>();
      for (const hit of hits) unique.set(crKey(provider, hit.projectId, hit.number), hit);

      for (const [key, hit] of unique) {
        if (hit.state === 'closed' || watches[key]) continue;
        if (!ruleMatchesRepo(rule, hit.projectPath)) continue;
        if ((await seenTable.has(key)) || (await historyTable.has(key))) continue;

        let cr: ChangeRequest;
        try {
          cr = await hydrate(client, hit);
        } catch (err) {
          console.warn(`[pr-tracker] could not load ${key}`, err);
          continue;
        }

        if (!ruleMatches(rule, cr, cr.projectPath)) continue;

        // Each repo decides which target branches matter (Settings → Repositories).
        const repo = await getOrDetectRepoConfig(client, cr.projectId, cr.projectPath).catch(() => null);
        if (repo && !repoAllowsTarget(repo, cr.targetBranch)) continue;

        watches[key] = createWatch(provider, cr, {
          ruleId: rule.id,
          notify: rule.notify,
          autoPromote: rule.autoPromote,
        });
        newlySeen.push({ key });
      }
    }
  }

  await seenTable.putMany(newlySeen);
  await storage.update('lastDiscovery', (all) => {
    all[provider] = startedAt;
  });
}
