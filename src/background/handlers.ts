import { auth } from '../api/auth';
import { createClient } from '../api/clients';
import { watchMr } from '../domain/mr-machine';
import { watchPipeline } from '../domain/pipelines';
import { detectTargetBranches } from '../domain/target-branches';
import { ensureMe, runPollTick } from '../domain/tick';
import { connectedProviders, getAccount } from '../platform/accounts';
import { historyDb } from '../platform/history-db';
import type { MessageHandlers } from '../platform/messaging';
import { notifications } from '../platform/notifications';
import { session } from '../platform/session';
import { storage } from '../platform/storage';
import { EXPECT_TOKEN_TTL_MS } from '../shared/constants';
import {
  hostOf,
  originOf,
  PROVIDER_META,
  projectKey,
  providerOf,
  samePath,
  shortCrRef,
  type ProviderId,
} from '../shared/providers';
import { coversPipeline, type Target } from '../shared/target';
import type { AddResult, Me, PipelineWatch, Watch } from '../shared/types';
import { refreshBadge } from './badge';
import { syncProviderContentScripts } from './content-scripts';
import { stateLock } from './lock';

export async function runLockedTick(): Promise<void> {
  await stateLock.run(async () => {
    try {
      await runPollTick();
    } catch (err) {
      console.warn('[pr-tracker] tick failed', err);
    }

    await refreshBadge();
  });
}

const sameTarget = (target: Target) => (w: Watch | PipelineWatch) =>
  providerOf(w) === target.provider && samePath(target.provider, w.projectPath, target.projectPath);

async function findWatch(target: Target): Promise<Watch | PipelineWatch | null> {
  const db = historyDb;
  const matches = sameTarget(target);

  if (target.kind === 'pipeline') {
    const { pipelineWatches, watches } = await storage.getMany(['pipelineWatches', 'watches']);

    const own = Object.values(pipelineWatches).find((w) => matches(w) && w.pipelineId === target.id);
    if (own) return own;

    const covering = Object.values(watches).find((w) => coversPipeline(w, target.provider, target.projectPath, target.id));
    if (covering) return covering;

    const pastPipes = await db.table('pipelineHistory').findAllByIndex('by_target', [target.projectPath, target.id]);
    const pastPipe = pastPipes.find(matches);
    if (pastPipe) return pastPipe;

    const candidates = await db.table('mrHistory').findAllByIndex('by_relatedPipelines', target.id);
    return candidates.find((w) => coversPipeline(w, target.provider, target.projectPath, target.id)) ?? null;
  }

  const watches = await storage.get('watches');
  const active = Object.values(watches).find((w) => matches(w) && w.iid === target.id);
  if (active) return active;

  const pastMrs = await db.table('mrHistory').findAllByIndex('by_target', [target.projectPath, target.id]);
  return pastMrs.find(matches) ?? null;
}

async function patchWatch(key: string, fn: (watch: Watch) => void): Promise<void> {
  await storage.update('watches', (all) => {
    if (all[key]) fn(all[key]);
  });
}

/** Explains, in the user's terms, why a URL cannot be watched with the current accounts. */
async function assertCanWatch(target: Target): Promise<void> {
  const { name } = PROVIDER_META[target.provider];
  const [account, settings] = await Promise.all([getAccount(target.provider), storage.get('settings')]);

  if (!account) throw new Error(`Connect your ${name} account first (Settings → Accounts).`);

  const configured = settings.providers[target.provider].baseUrl;
  if (target.origin && originOf(configured) !== target.origin) {
    throw new Error(`This link is on ${hostOf(target.origin)}, but your ${name} account is on ${hostOf(configured)}.`);
  }
}

async function connect(provider: ProviderId, signIn: () => Promise<void>): Promise<Me> {
  const me = await stateLock.run(async () => {
    await signIn();

    try {
      return await ensureMe(await createClient(provider));
    } catch (err) {
      // Do not keep credentials we could not use.
      await auth.signOut(provider);
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`${PROVIDER_META[provider].name} did not accept these credentials. ${reason}`);
    }
  });

  await syncProviderContentScripts();
  void runLockedTick();
  return me;
}

export function createMessageHandlers(): MessageHandlers {
  return {
    status: ({ target }) => findWatch(target),

    watch: async ({ target }) => {
      await assertCanWatch(target);

      if (target.kind === 'pipeline') {
        const owner = await findWatch(target);
        if (owner && !owner.finishedAt && 'stage' in owner) {
          return {
            key: owner.key,
            finished: false,
            message: `Already watched as part of ${owner.projectPath.split('/').pop()}${shortCrRef(providerOf(owner), owner.iid)} “${owner.title}”.`,
          } satisfies AddResult;
        }
      }

      const result = await stateLock.run(async () => {
        const client = await createClient(target.provider);
        return target.kind === 'pipeline'
          ? watchPipeline(client, target.projectPath, target.id)
          : watchMr(client, target.projectPath, target.id);
      });

      await refreshBadge();
      return result;
    },

    unwatch: async ({ key }) => {
      await stateLock.run(async () => {
        await storage.update('watches', (all) => {
          delete all[key];
        });
        await storage.update('pipelineWatches', (all) => {
          delete all[key];
        });
      });

      await refreshBadge();
    },

    mutePipeline: async ({ key, muted }) => {
      await stateLock.run(async () => {
        await storage.update('pipelineWatches', (all) => {
          if (all[key]) all[key].muted = muted;
        });
      });
    },

    promote: async ({ key }) => {
      await stateLock.run(() =>
        patchWatch(key, (watch) => {
          watch.promoteRequested = true;
          watch.log.push({ at: new Date().toISOString(), text: 'Promotion requested' });
        }),
      );

      void runLockedTick();
      return true;
    },

    patchWatch: async ({ key, patch }) => {
      await stateLock.run(() =>
        patchWatch(key, (watch) => {
          Object.assign(watch, patch);
        }),
      );
    },

    tick: () => runLockedTick(),

    signInGitLabOAuth: () => connect('gitlab', () => auth.signInWithGitLabOAuth()),

    githubDeviceStart: () => auth.startGitHubDeviceFlow(),

    githubDevicePoll: async ({ deviceCode }) => {
      // Polling only stores the token once GitHub has authorized it; then it is verified like any sign-in.
      const status = await auth.pollGitHubDeviceFlow(deviceCode);
      if (status !== 'done') return { status };

      return { status: 'done', me: await connect('github', async () => undefined) };
    },

    signInToken: async ({ provider, token }) => {
      const me = await connect(provider, () => auth.signInWithToken(provider, token));
      await session.clearExpectToken(provider);
      return me;
    },

    signOut: async ({ provider }) => {
      await stateLock.run(() => auth.signOut(provider));
      await refreshBadge();
    },

    readFeed: async ({ ids }) => {
      await stateLock.run(async () => {
        await storage.update('feed', (feed) =>
          feed.map((item) => (!ids || ids.includes(item.id) ? { ...item, read: true } : item)),
        );
      });
    },

    expectToken: async ({ provider }) => {
      await session.setExpectTokenUntil(provider, Date.now() + EXPECT_TOKEN_TTL_MS);
      return true;
    },

    isExpectingToken: async ({ provider }) => {
      const until = await session.getExpectTokenUntil(provider);
      if (until === null || until <= Date.now()) return false;

      return !(await getAccount(provider));
    },

    setUiCollapsed: async ({ collapsed }) => {
      await stateLock.run(() => storage.set('uiCollapsed', collapsed));
    },

    updateSettings: ({ patch }) =>
      stateLock.run(() =>
        storage.update('settings', (current) => ({
          ...current,
          ...patch,
          providers: current.providers,
          pollMinutes:
            patch.pollMinutes !== undefined ? Math.max(0.5, Number(patch.pollMinutes) || 1) : current.pollMinutes,
        })),
      ),

    updateProviderSettings: ({ provider, patch }) =>
      stateLock.run(() =>
        storage.update('settings', (current) => ({
          ...current,
          providers: { ...current.providers, [provider]: { ...current.providers[provider], ...patch } },
        })),
      ),

    syncContentScripts: () => syncProviderContentScripts(),

    detectTargetBranches: async ({ providers }) => {
      const accounts = await storage.get('accounts');
      const wanted = connectedProviders(accounts).filter((p) => !providers?.length || providers.includes(p));

      const sources = await Promise.all(
        wanted.map(async (provider) => {
          const client = await createClient(provider);
          return { client, username: (await ensureMe(client)).username };
        }),
      );

      return detectTargetBranches(sources);
    },

    saveRule: ({ rule }) =>
      stateLock.run(() =>
        storage.update('rules', (rules) => {
          const exists = rules.some((r) => r.id === rule.id);
          return exists ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule];
        }),
      ),

    deleteRule: ({ id }) =>
      stateLock.run(() => storage.update('rules', (rules) => rules.filter((r) => r.id !== id))),

    saveRepo: ({ repo }) =>
      stateLock.run(() =>
        storage.update('repos', (repos) => {
          repos[projectKey(providerOf(repo), repo.projectId)] = repo;
        }),
      ),

    deleteRepo: ({ key }) =>
      stateLock.run(() =>
        storage.update('repos', (repos) => {
          delete repos[key];
        }),
      ),

    getHistory: async ({ limit }) => {
      const db = historyDb;
      const [mrs, pipelines] = await Promise.all([
        db.table('mrHistory').recent('by_finishedAt', limit),
        db.table('pipelineHistory').recent('by_finishedAt', limit),
      ]);
      return { mrs, pipelines };
    },

    testToast: async () => {
      const { settings, accounts } = await storage.getMany(['settings', 'accounts']);
      const provider = connectedProviders(accounts)[0] ?? 'gitlab';

      await stateLock.run(() =>
        notifications.show({
          title: '✅ Test notification',
          message: 'Toasts on GitLab and GitHub pages will appear in this corner.',
          url: settings.providers[provider].baseUrl,
          severity: 'success',
          provider,
        }),
      );
    },
  };
}
