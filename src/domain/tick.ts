import { createClient } from '../api/clients';
import { AuthMissingError } from '../api/http';
import type { ProviderClient } from '../api/provider';
import { connectedProviders, migrateLegacyStorage, patchAccount, setAccountError } from '../platform/accounts';
import { bumpHistoryRevision, historyDb } from '../platform/history-db';
import { storage } from '../platform/storage';
import { FINISHED_STAGES } from '../shared/constants';
import { PROVIDER_META, providerOf } from '../shared/providers';
import { createDefaultRule, ruleAppliesTo } from '../shared/rules';
import type { Me, Watch } from '../shared/types';
import { discoverMrs } from './discovery';
import { detectTargetBranches } from './target-branches';
import { advanceWatch } from './mr-machine';
import { tickPipelines } from './pipelines';

export async function ensureMe(client: ProviderClient): Promise<Me> {
  const { accounts, rules } = await storage.getMany(['accounts', 'rules']);
  const cached = accounts[client.provider]?.me;
  if (cached) return cached;

  const me = await client.me();
  await patchAccount(client.provider, { me, error: null });

  // First connect of a provider no rule covers yet: add one for it, starting from the branches
  // this person actually merges into there rather than an assumed master.
  if (!rules.some((r) => ruleAppliesTo(r, client.provider))) {
    const { suggested } = await detectTargetBranches([{ client, username: me.username }]);
    const rule = createDefaultRule(`All my ${PROVIDER_META[client.provider].cr}s`, suggested);
    rule.providers = [client.provider];
    await storage.update('rules', (all) => [...all, rule]);
  }

  return me;
}

async function tickProvider(client: ProviderClient, watches: Record<string, Watch>, finished: Watch[]): Promise<void> {
  const me = await ensureMe(client);

  try {
    await discoverMrs(client, me, watches);
  } catch (err) {
    console.warn(`[pr-tracker] ${client.provider} discovery failed`, err);
  }

  try {
    await tickPipelines(client);
  } catch (err) {
    console.warn(`[pr-tracker] ${client.provider} pipeline watches failed`, err);
  }

  for (const watch of Object.values(watches)) {
    if (providerOf(watch) !== client.provider) continue;

    try {
      await advanceWatch(client, watch);
      watch.updatedAt = new Date().toISOString();
    } catch (err) {
      console.warn(`[pr-tracker] ${watch.key} failed`, err);
      if (err instanceof AuthMissingError) throw err;
    }

    if (FINISHED_STAGES.has(watch.stage)) {
      watch.finishedAt = new Date().toISOString();
      finished.push(watch);
      delete watches[watch.key];
    }
  }
}

export async function runPollTick(): Promise<void> {
  await migrateLegacyStorage();

  const { settings, accounts } = await storage.getMany(['settings', 'accounts']);
  const providers = connectedProviders(accounts);
  if (settings.paused || !providers.length) return;

  const watches = await storage.get('watches');
  const finished: Watch[] = [];

  for (const provider of providers) {
    try {
      await tickProvider(await createClient(provider), watches, finished);
      await setAccountError(provider, null);
    } catch (err) {
      // Auth failures already recorded the account error; other providers keep going.
      console.warn(`[pr-tracker] ${provider} tick failed`, err);
    }
  }

  await storage.set('watches', watches);

  if (finished.length) {
    await historyDb.table('mrHistory').putMany(finished);
    await bumpHistoryRevision();
  }
}
