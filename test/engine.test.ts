import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutoPromote, GitLabMergeRequest, NotifyPrefs } from '../src/shared/types';

const local: Record<string, unknown> = {};
const session: Record<string, unknown> = {};
const notifications: { title: string; message: string; requireInteraction?: boolean }[] = [];

const createStorageArea = (data: Record<string, unknown>) => ({
  get: async (keys: string | string[]) => {
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (k in data) out[k] = structuredClone(data[k]);
      }
      return out;
    }
    return keys in data ? { [keys]: structuredClone(data[keys]) } : {};
  },
  set: async (obj: Record<string, unknown>) => {
    Object.assign(data, structuredClone(obj));
  },
  remove: async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
  },
});

(globalThis as unknown as { chrome: unknown }).chrome = {
  storage: { local: createStorageArea(local), session: createStorageArea(session) },
  runtime: { getURL: (p: string) => `chrome-extension://x/${p}` },
  identity: { getRedirectURL: () => 'https://x.chromiumapp.org/' },
  notifications: {
    create: (_id: string, opts: { title: string; message: string; requireInteraction?: boolean }) =>
      notifications.push(opts),
  },
};

const PID = 7;
const state = {
  feature: { iid: 1, state: 'opened' as const, target_branch: 'develop', merge_commit_sha: null as string | null },
  promo: null as null | {
    iid: number;
    state: 'opened' | 'merged';
    merge_when_pipeline_succeeds: boolean;
    merge_commit_sha: string | null;
    detailed_merge_status: string;
  },
  master: 'm0',
  develop: 'd0',
  ancestry: new Set<string>(),
  pipelines: [] as { id: number; status: string; ref: string; sha: string }[],
  discussions: [] as {
    id: string;
    individual_note: boolean;
    notes: { id: number; body: string; author: { username: string }; system: boolean; resolvable: boolean; resolved?: boolean }[];
  }[],
  approvals: {
    approved: false,
    approvals_required: 0,
    approvals_left: 0,
    approved_by: [] as { user: { username: string } }[],
  },
  calls: [] as string[],
};

const mrJson = (iid: number, extra: Partial<GitLabMergeRequest>): GitLabMergeRequest => ({
  id: iid,
  iid,
  project_id: PID,
  title: iid === 1 ? 'Feature' : 'Release',
  state: 'opened',
  source_branch: iid === 1 ? 'feat' : 'develop',
  target_branch: iid === 1 ? 'develop' : 'master',
  web_url: `https://gitlab.com/g/app/-/merge_requests/${iid}`,
  sha: iid === 1 ? 'f1' : state.develop,
  merge_commit_sha: null,
  squash_commit_sha: null,
  author: { username: 'nik' },
  references: { full: `g/app!${iid}` },
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '',
  head_pipeline: null,
  ...extra,
});

type FetchInit = { method?: string; body?: string; headers?: Record<string, string> };

const baseFetch = async (url: string, init: FetchInit = {}): Promise<Response> => {
  const u = new URL(url);
  if (u.host === 'api.github.com') return githubFetch(u, init);
  const path = u.pathname.replace('/api/v4', '');
  const method = init.method ?? 'GET';
  state.calls.push(`${method} ${path}`);
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  if (path === '/user') return ok({ id: 1, username: 'nik', name: 'Nik', avatar_url: '' });
  if (path === '/merge_requests') {
    const reqState = u.searchParams.get('state');
    const after = u.searchParams.get('created_after');
    if (reqState === 'opened') {
      return ok(state.feature.state === 'opened' ? [mrJson(1, state.feature)] : []);
    }
    return ok(after && after > '2025-01-01T00:00:00Z' ? [] : [mrJson(1, state.feature)]);
  }
  const single = path.match(new RegExp(`^/projects/${PID}/pipelines/(\\d+)(/jobs)?$`));
  if (single) {
    const p = state.pipelines.find((x) => x.id === Number(single[1]))!;
    if (single[2]) return ok(p.status === 'failed' ? [{ name: 'Lint', stage: 'test' }] : []);
    return ok({ ...p, web_url: `https://gitlab.com/g/app/-/pipelines/${p.id}` });
  }
  if (path.includes('/repository/commits/')) return ok({ title: 'Fix the thing' });
  if (path === `/projects/${PID}` || path === '/projects/g%2Fapp') {
    return ok({ id: PID, path_with_namespace: 'g/app', default_branch: 'develop' });
  }
  const br = path.match(/\/repository\/branches\/(.+)$/);
  if (br) {
    const name = decodeURIComponent(br[1]);
    if (name === 'main') return ok({ message: '404' }, 404);
    return ok({ name, commit: { id: name === 'master' ? state.master : state.develop } });
  }
  if (path.endsWith('/repository/merge_base')) {
    const [a, b] = u.searchParams.getAll('refs[]');
    return ok({ id: state.ancestry.has(`${a}>${b}`) ? a : 'other' });
  }
  if (path === `/projects/${PID}/merge_requests/1`) return ok(mrJson(1, state.feature));
  if (path === `/projects/${PID}/merge_requests/1/discussions`) return ok(state.discussions);
  if (path === `/projects/${PID}/merge_requests/1/approvals`) return ok(state.approvals);
  if (path === `/projects/${PID}/merge_requests` && method === 'GET' && u.searchParams.get('state') === 'all') {
    const develop = [5, 6, 7].map((iid) => mrJson(iid, { target_branch: 'develop' }));
    return ok([mrJson(1, state.feature), ...develop, mrJson(8, { target_branch: 'release' })]);
  }
  if (path === `/projects/${PID}/merge_requests` && method === 'GET') {
    return ok(state.promo && state.promo.state === 'opened' ? [mrJson(state.promo.iid, state.promo)] : []);
  }
  if (path === `/projects/${PID}/merge_requests` && method === 'POST') {
    const body = JSON.parse(init.body!) as { remove_source_branch: boolean };
    assert.equal(body.remove_source_branch, false, 'must never delete develop');
    state.promo = {
      iid: 2,
      state: 'opened',
      merge_when_pipeline_succeeds: false,
      merge_commit_sha: null,
      detailed_merge_status: 'ci_must_pass',
    };
    return ok(mrJson(2, state.promo), 201);
  }
  if (path === `/projects/${PID}/merge_requests/2/merge` && method === 'PUT') {
    const body = JSON.parse(init.body!) as { should_remove_source_branch: boolean };
    assert.equal(body.should_remove_source_branch, false);
    state.promo!.merge_when_pipeline_succeeds = true;
    return ok(mrJson(2, state.promo!));
  }
  if (path === `/projects/${PID}/merge_requests/2`) return ok(mrJson(2, state.promo!));
  if (path === `/projects/${PID}/pipelines`) {
    let list = state.pipelines.filter((p) => p.ref === u.searchParams.get('ref'));
    if (u.searchParams.get('sha')) list = list.filter((p) => p.sha === u.searchParams.get('sha'));
    if (u.searchParams.get('status')) list = list.filter((p) => p.status === u.searchParams.get('status'));
    return ok(list.map((p) => ({ ...p, web_url: `https://gitlab.com/g/app/-/pipelines/${p.id}` })).reverse());
  }
  if (path === '/html-502') return new Response('<html><body>502 Bad Gateway</body></html>', { status: 502 });
  return ok({ message: `unhandled ${method} ${path}` }, 500);
};


interface GhRunFixture {
  id: number;
  workflow_id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  head_branch: string;
  event: string;
}

const gh = {
  pr: {
    number: 5,
    node_id: 'PR_5',
    title: 'Add search',
    state: 'open' as 'open' | 'closed',
    draft: false,
    merged_at: null as string | null,
    merge_commit_sha: null as string | null,
    mergeable_state: 'blocked',
    auto_merge: null as unknown,
    html_url: 'https://github.com/acme/web/pull/5',
    user: { login: 'nikgh' },
    head: { ref: 'feat-search', sha: 'h1' },
    base: { ref: 'main', repo: { full_name: 'acme/web' } },
  },
  runs: [] as GhRunFixture[],
  threads: [] as { id: string; isResolved: boolean; comments: { nodes: { body: string; url: string; author: { login: string } }[] } }[],
  reviews: [] as { state: string; author: { login: string } }[],
  reviewDecision: null as string | null,
  autoMergeError: null as string | null,
  calls: [] as string[],
  authHeaders: [] as string[],
};

const githubFetch = async (u: URL, init: FetchInit): Promise<Response> => {
  const method = init.method ?? 'GET';
  const path = u.pathname;
  gh.calls.push(`${method} ${path}${u.search}`);
  gh.authHeaders.push(init.headers?.Authorization ?? '');
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const runJson = (r: GhRunFixture) => ({
    ...r,
    display_title: gh.pr.title,
    html_url: `https://github.com/acme/web/actions/runs/${r.id}`,
    created_at: `2025-01-01T00:00:${String(r.id % 60).padStart(2, '0')}Z`,
  });

  if (path === '/user') return ok({ id: 9, login: 'nikgh', name: 'Nik', avatar_url: 'https://avatars/x' });
  if (path === '/search/issues') {
    const q = u.searchParams.get('q') ?? '';
    if (q.includes('is:open') && gh.pr.state !== 'open') return ok({ items: [] });
    return ok({
      items: [
        {
          number: gh.pr.number,
          title: gh.pr.title,
          state: gh.pr.state,
          html_url: gh.pr.html_url,
          repository_url: 'https://api.github.com/repos/acme/web',
          pull_request: { merged_at: gh.pr.merged_at },
        },
      ],
    });
  }
  if (path === '/repos/acme/web') {
    return ok({ id: 77, full_name: 'acme/web', default_branch: 'main', html_url: 'https://github.com/acme/web' });
  }
  if (/^\/repos\/acme\/web\/pulls\/\d+$/.test(path)) return ok(gh.pr);
  if (path === '/repos/acme/web/pulls' && u.searchParams.get('state') === 'all') {
    return ok([{ ...gh.pr, created_at: '2025-01-02T00:00:00Z' }, { ...gh.pr, number: 4, created_at: '2025-01-01T00:00:00Z' }]);
  }
  if (path === '/repos/acme/web/pulls/5/merge' && method === 'PUT') {
    gh.pr = { ...gh.pr, state: 'closed', merged_at: '2025-01-02T00:00:00Z', merge_commit_sha: 'gm1' };
    return ok({ merged: true, sha: 'gm1' });
  }
  const branch = path.match(/^\/repos\/acme\/web\/branches\/(.+)$/);
  if (branch) {
    return decodeURIComponent(branch[1]) === 'main'
      ? ok({ name: 'main', commit: { sha: gh.pr.merge_commit_sha ?? 'gm0' } })
      : ok({ message: 'Branch not found' }, 404);
  }
  const run = path.match(/^\/repos\/acme\/web\/actions\/runs\/(\d+)(\/jobs)?$/);
  if (run) {
    const r = gh.runs.find((x) => x.id === Number(run[1]))!;
    if (run[2]) return ok({ jobs: [{ name: 'test', conclusion: r.conclusion }, { name: 'lint', conclusion: 'success' }] });
    return ok(runJson(r));
  }
  if (path === '/repos/acme/web/actions/runs') {
    let list = gh.runs;
    const sha = u.searchParams.get('head_sha');
    const br = u.searchParams.get('branch');
    const event = u.searchParams.get('event');
    if (sha) list = list.filter((r) => r.head_sha === sha);
    if (br) list = list.filter((r) => r.head_branch === br);
    if (event) list = list.filter((r) => r.event === event);
    return ok({ workflow_runs: [...list].reverse().map(runJson) });
  }
  if (/\/commits\/[^/]+\/check-runs$/.test(path)) return ok({ check_runs: [] });
  if (/\/commits\/[^/]+\/status$/.test(path)) return ok({ state: 'pending', statuses: [] });
  const compare = path.match(/^\/repos\/acme\/web\/compare\/(.+)\.\.\.(.+)$/);
  if (compare) return ok({ status: compare[1] === compare[2] ? 'identical' : 'ahead' });
  if (path === '/graphql') {
    const body = JSON.parse(init.body!) as { query: string };
    if (body.query.includes('enablePullRequestAutoMerge')) {
      if (gh.autoMergeError) return ok({ errors: [{ message: gh.autoMergeError }] });
      gh.pr = { ...gh.pr, auto_merge: { enabled_by: { login: 'nikgh' } } };
      return ok({ data: { enablePullRequestAutoMerge: { pullRequest: { autoMergeRequest: { enabledAt: 'now' } } } } });
    }
    return ok({
      data: {
        repository: {
          pullRequest: {
            reviewDecision: gh.reviewDecision,
            latestOpinionatedReviews: { nodes: gh.reviews },
            reviewThreads: { nodes: gh.threads },
          },
        },
      },
    });
  }
  return ok({ message: `unhandled github ${method} ${path}` }, 500);
};

(globalThis as unknown as { fetch: typeof baseFetch }).fetch = baseFetch;

const { runPollTick } = await import('../src/domain/tick');
const { catchUpWatch } = await import('../src/domain/mr-machine');
const { createWatch } = await import('../src/domain/watch-factory');
const { watchPipeline } = await import('../src/domain/pipelines');
const { GitLabClient, toChangeRequest } = await import('../src/api/gitlab');
const { GitHubClient, rollUpStatuses } = await import('../src/api/github');
const { ProviderError } = await import('../src/api/http');
const { parseTarget } = await import('../src/shared/target');
const { hydrateSettings } = await import('../src/platform/storage');
const { notifications: notificationService } = await import('../src/platform/notifications');
const { describeWatch, stageText } = await import('../src/shared/format');
const { DEFAULT_SETTINGS } = await import('../src/shared/constants');
const { coversPipeline } = await import('../src/shared/target');
const { historyDb } = await import('../src/platform/history-db');
const { storage: store } = await import('../src/platform/storage');

const firstWatch = async () => Object.values(await store.get('watches'))[0];
const ALL_NOTIFY: NotifyPrefs = { merged: true, promotion: true, masterMerged: true, staging: true, failures: true };
const glWatch = (mr: GitLabMergeRequest, autoPromote: AutoPromote, notify = ALL_NOTIFY) =>
  createWatch('gitlab', toChangeRequest(mr), { ruleId: null, notify, autoPromote });
const titles = () => notifications.map((n) => n.title);

test('feature → develop → auto promotion → master pipeline → deployed', async () => {
  // Pre-multi-provider installs stored a single GitLab login under `auth`.
  local.auth = { kind: 'pat', token: 't' };
  local.settings = { baseUrl: 'https://gitlab.com', oauthClientId: '', pollMinutes: 1 };
  // Promotion is opt-in per repo.
  local.repos = { [PID]: { projectId: PID, path: 'g/app', deployBranch: 'master', promotion: { from: 'develop', to: 'master' } } };
  await runPollTick();
  assert.equal(local.auth, undefined, 'legacy auth key removed');
  assert.deepEqual((await store.get('accounts')).gitlab?.auth, { kind: 'pat', token: 't' }, 'migrated to accounts.gitlab');
  assert.equal((await store.get('accounts')).gitlab?.me?.username, 'nik');
  const [glRule] = await store.get('rules');
  assert.deepEqual(glRule.providers, ['gitlab']);
  assert.deepEqual(glRule.targetBranches, [], 'rules do not guess branches');
  const repo = (await store.get('repos'))[PID];
  assert.deepEqual(repo.targetBranches, ['develop'], 'existing repo config gets its target branches detected');
  assert.equal(repo.targetStats?.sample, 5);
  assert.deepEqual(repo.promotion, { from: 'develop', to: 'master' }, 'detection keeps the promotion setting');
  assert.equal((await firstWatch()).stage, 'open', 'picks up open MR from the last 7 days on first sign-in');
  await store.update('watches', (all) => {
    for (const w of Object.values(all)) w.autoPromote = 'on';
  });
  await store.update('rules', (r) => r.map((x) => ({ ...x, autoPromote: 'on' })));

  state.feature = { ...state.feature, state: 'merged' as unknown as 'opened', merge_commit_sha: 'f1m' };
  state.develop = 'f1m';
  state.ancestry.add('f1m>f1m');
  await runPollTick();
  let w = await firstWatch();
  assert.equal(w.stage, 'promotion_open', 'promotion MR created in the same tick');
  assert.equal(w.promotion?.iid, 2);
  assert.ok(w.mergedAt, 'mergedAt timestamp recorded');
  assert.ok(titles().includes('Merged into develop'));
  assert.ok(titles().includes('Opened develop → master'));

  await runPollTick();
  w = await firstWatch();
  assert.equal(w.promotion?.autoMergeSet, true);
  assert.ok(titles().includes('Auto-merge enabled'));

  state.promo = { ...state.promo!, state: 'merged', merge_commit_sha: 'm1' };
  state.master = 'm1';
  state.pipelines.push({ id: 100, status: 'running', ref: 'master', sha: 'm1' });
  await runPollTick();
  w = await firstWatch();
  assert.equal(w.stage, 'on_master');
  assert.equal(w.pipeline?.status, 'running');
  assert.ok(titles().includes('Merged into master'));
  assert.ok(!titles().includes('✅ Deployed'), 'merged is not enough, pipeline must finish');

  state.pipelines[0].status = 'failed';
  await runPollTick();
  assert.ok(titles().includes('❌ master pipeline failed'));
  assert.equal((await firstWatch()).stage, 'on_master', 'keeps watching after failure');

  state.pipelines[0].status = 'success';
  await runPollTick();
  assert.equal(await firstWatch(), undefined, 'moved to history');
  const [done] = await historyDb.table('mrHistory').recent('by_finishedAt', 10);
  assert.equal(done.stage, 'done');
  assert.ok(coversPipeline(done, 'gitlab', 'g/app', 100), 'master pipeline counts as part of the MR');
  assert.ok(!coversPipeline(done, 'gitlab', 'g/app', 999));
  assert.ok(!coversPipeline(done, 'github', 'g/app', 100), 'same path on another provider is unrelated');
  assert.ok(titles().includes('✅ Deployed'));

  await runPollTick();
  assert.equal(Object.keys(await store.get('watches')).length, 0);
  assert.equal(titles().filter((t) => t === '✅ Deployed').length, 1);
});

test('pipeline watch notifies when it finishes, with failed job names', async () => {
  state.pipelines.push({ id: 200, status: 'running', ref: 'feat', sha: 'f9' });
  const res = await watchPipeline(new GitLabClient('https://gitlab.com'), 'g/app', 200);
  assert.equal(res.finished, false);
  assert.equal((await store.get('pipelineWatches'))[res.key].title, 'Fix the thing');

  await runPollTick();
  assert.equal(Object.keys(await store.get('pipelineWatches')).length, 1);

  state.pipelines.find((p) => p.id === 200)!.status = 'failed';
  await runPollTick();
  assert.equal(Object.keys(await store.get('pipelineWatches')).length, 0);
  const last = notifications.at(-1)!;
  assert.equal(last.title, '❌ Pipeline failed');
  assert.match(last.message, /Failed: Lint/);
  const [pipeHist] = await historyDb.table('pipelineHistory').recent('by_finishedAt', 10);
  assert.equal(pipeHist.status, 'failed');
});

test('a develop → master MR is tracked until deployed but never promoted', async () => {
  const callsBefore = state.calls.length;
  const promoMr = mrJson(3, {
    state: 'merged',
    source_branch: 'develop',
    target_branch: 'master',
    merge_commit_sha: 'm3',
  });
  const w = glWatch(promoMr, 'on');
  await store.update('watches', (all) => {
    all[w.key] = w;
  });

  (globalThis as unknown as { fetch: typeof baseFetch }).fetch = (url, init) =>
    new URL(url).pathname.endsWith(`/projects/${PID}/merge_requests/3`)
      ? Promise.resolve(new Response(JSON.stringify(promoMr)))
      : baseFetch(url, init);
  state.pipelines.push({ id: 300, status: 'running', ref: 'master', sha: 'm3' });

  await runPollTick();
  const watched = (await store.get('watches'))[w.key];
  assert.equal(watched.stage, 'on_master');
  assert.equal(watched.promotion, undefined);
  assert.ok(!state.calls.slice(callsBefore).some((c) => c.startsWith('POST') || c.startsWith('PUT')));
  assert.ok(!notifications.some((n) => n.message.includes('!3') && /Promote|Opening/.test(n.message)));

  state.pipelines.find((p) => p.id === 300)!.status = 'success';
  await runPollTick();
  const [latest] = await historyDb.table('mrHistory').recent('by_finishedAt', 1);
  assert.equal(latest.key, w.key);
  assert.equal(notifications.at(-1)!.title, '✅ Deployed');
  (globalThis as unknown as { fetch: typeof baseFetch }).fetch = baseFetch;
});

test('manually adding an already-finished MR catches up silently and reports it', async () => {
  state.ancestry.add('f1m>m1');
  state.master = 'm1';
  const before = notifications.length;

  const w = glWatch(mrJson(1, state.feature), 'on');
  const { finished, repo } = await catchUpWatch(new GitLabClient('https://gitlab.com'), w);

  assert.equal(finished, true);
  assert.equal(w.stage, 'done');
  assert.equal(notifications.length, before, 'no notifications for stages that already happened');
  assert.match(describeWatch(w, repo), /Already deployed from master/);
  assert.ok(w.log.some((l) => l.text === '✅ Deployed'), 'stages still recorded in the log');
  assert.equal(w.catchingUp, undefined);
});

test('manually adding a pipeline that already finished goes straight to history', async () => {
  const before = notifications.length;
  const res = await watchPipeline(new GitLabClient('https://gitlab.com'), 'g/app', 100);
  assert.equal(res.finished, true);
  assert.match(res.message, /already passed/);
  assert.equal(Object.keys(await store.get('pipelineWatches')).length, 0);
  await runPollTick();
  assert.equal(notifications.length, before);
});

test('notifications record explicit severity in the feed even with system notifications off', async () => {
  const before = notifications.length;
  await store.update('settings', (s) => ({ ...s, desktopNotifications: false }));
  await notificationService.show({
    title: 'On staging',
    message: 'x',
    url: 'https://gitlab.com/a',
    severity: 'success',
    promoteKey: 'k',
  });
  assert.equal(notifications.length, before, 'no OS notification');
  const [item] = await store.get('feed');
  assert.equal(item.title, 'On staging');
  assert.equal(item.severity, 'success');
  assert.equal(item.read, false);
  assert.equal(item.promoteKey, 'k');
  await store.update('settings', (s) => ({ ...s, desktopNotifications: true }));
});

test('non-JSON HTTP error pages throw ProviderError instead of SyntaxError', async () => {
  const gl = new GitLabClient('https://gitlab.com');
  await assert.rejects(
    () => gl.get('/html-502'),
    (err: unknown) => err instanceof ProviderError && err.status === 502,
  );
});

test('on_master status is green while pipeline runs and red if it fails, and toast defaults to bottom-right', () => {
  assert.equal(DEFAULT_SETTINGS.toastPosition, 'bottom-right');
  const base = glWatch(mrJson(9, { state: 'merged' }), 'off');
  base.stage = 'on_master';
  base.pipeline = { id: 1, webUrl: 'https://gitlab.com/g/app/-/pipelines/1', status: 'running' };
  const running = stageText(base);
  assert.equal(running.tone, 'ok');
  assert.match(running.text, /On master/);

  base.pipeline.status = 'failed';
  const failed = stageText(base);
  assert.equal(failed.tone, 'bad');
});

test('notifies for new open threads from others, ignores comments/resolved/own threads, and respects toggle', async () => {
  state.feature = { iid: 1, state: 'opened', target_branch: 'develop', merge_commit_sha: null };
  const w = glWatch(mrJson(1, { state: 'opened' }), 'off');
  await store.update('watches', (all) => {
    all[w.key] = w;
  });

  state.discussions = [
    {
      id: 'd-comment',
      individual_note: true,
      notes: [{ id: 10, body: 'Just a regular comment', author: { username: 'sam' }, system: false, resolvable: false }],
    },
    {
      id: 'd-resolved',
      individual_note: false,
      notes: [{ id: 11, body: 'Already resolved', author: { username: 'sam' }, system: false, resolvable: true, resolved: true }],
    },
    {
      id: 'd-self',
      individual_note: false,
      notes: [{ id: 12, body: 'My own thread', author: { username: 'nik' }, system: false, resolvable: true, resolved: false }],
    },
    {
      id: 'd-open',
      individual_note: false,
      notes: [{ id: 13, body: 'Please handle null here', author: { username: 'sam' }, system: false, resolvable: true, resolved: false }],
    },
  ];

  const before = notifications.length;
  await runPollTick();
  assert.equal(notifications.length, before + 1);
  assert.equal(notifications.at(-1)!.title, '💬 New open thread');
  assert.match(notifications.at(-1)!.message, /@sam: Please handle null here/);

  // Deduplicated on subsequent ticks
  await runPollTick();
  assert.equal(notifications.length, before + 1);

  // Disabled via settings toggle
  await store.update('settings', (s) => ({ ...s, notifyNewThreads: false }));
  state.discussions.push({
    id: 'd-open-2',
    individual_note: false,
    notes: [{ id: 14, body: 'Another thread', author: { username: 'sam' }, system: false, resolvable: true, resolved: false }],
  });
  await runPollTick();
  assert.equal(notifications.length, before + 1);

  await store.update('settings', (s) => ({ ...s, notifyNewThreads: true }));
  await store.update('watches', (all) => {
    delete all[w.key];
  });
  state.discussions = [];
});

test('notifies when required approvals are reached (defaults to 2 when repo has 0 required)', async () => {
  state.feature = { iid: 1, state: 'opened', target_branch: 'develop', merge_commit_sha: null };
  const w = glWatch(mrJson(1, { state: 'opened' }), 'off');
  await store.update('watches', (all) => {
    all[w.key] = w;
  });

  // 1 approval is not enough when repo reports approvals_required = 0 (fallback = 2)
  state.approvals = {
    approved: true,
    approvals_required: 0,
    approvals_left: 0,
    approved_by: [{ user: { username: 'alice' } }],
  };
  const before = notifications.length;
  await runPollTick();
  assert.equal(notifications.length, before);

  // 2 approvals satisfies fallback of 2
  state.approvals = {
    approved: true,
    approvals_required: 0,
    approvals_left: 0,
    approved_by: [{ user: { username: 'alice' } }, { user: { username: 'bob' } }],
  };
  await runPollTick();
  assert.equal(notifications.length, before + 1);
  assert.equal(notifications.at(-1)!.title, '👍 MR approved');
  assert.match(notifications.at(-1)!.message, /Approved by @alice, @bob \(2\/2\)/);

  // Deduplicated on subsequent ticks
  await runPollTick();
  assert.equal(notifications.length, before + 1);

  await store.update('watches', (all) => {
    delete all[w.key];
  });
  state.approvals = { approved: false, approvals_required: 0, approvals_left: 0, approved_by: [] };
});


test('GitHub: a PR is discovered, reports failing checks, threads and approval, then reaches main', async () => {
  await store.update('accounts', (all) => {
    all.github = { auth: { kind: 'pat', token: 'ghp_test' }, me: null, error: null, connectedAt: new Date().toISOString() };
  });

  await runPollTick();
  const key = 'gh:acme/web!5';
  let w = (await store.get('watches'))[key];
  assert.ok(w, 'open PR picked up by the default rule on first GitHub sync');
  assert.equal(w.provider, 'github');
  assert.equal(w.stage, 'open');
  assert.equal((await store.get('accounts')).github?.me?.username, 'nikgh');
  assert.ok(gh.authHeaders.every((hdr) => hdr === 'Bearer ghp_test'), 'GitHub calls use a bearer token');
  assert.ok(gh.calls.some((c) => c.includes('/search/issues') && decodeURIComponent(c).includes('author:nikgh')));
  assert.equal((await store.get('repos'))['gh:acme/web']?.deployBranch, 'main');
  const ghRule = (await store.get('rules')).find((r) => r.providers?.includes('github'));
  assert.equal(ghRule?.name, 'All my PRs', 'GitHub gets its own rule instead of inheriting GitLab branches');
  assert.deepEqual((await store.get('repos'))['gh:acme/web']?.targetBranches, ['main'], 'new repo detects its own targets');

  gh.runs.push({ id: 501, workflow_id: 1, name: 'CI', status: 'completed', conclusion: 'failure', head_sha: 'h1', head_branch: 'feat-search', event: 'pull_request' });
  gh.threads = [
    { id: 'T1', isResolved: false, comments: { nodes: [{ body: 'Rename this', url: 'https://github.com/acme/web/pull/5#discussion_r1', author: { login: 'rev' } }] } },
    { id: 'T2', isResolved: true, comments: { nodes: [{ body: 'done', url: 'x', author: { login: 'rev' } }] } },
    { id: 'T3', isResolved: false, comments: { nodes: [{ body: 'my note', url: 'y', author: { login: 'nikgh' } }] } },
  ];
  gh.reviewDecision = 'APPROVED';
  gh.reviews = [{ state: 'APPROVED', author: { login: 'rev' } }];

  await runPollTick();
  const fail = notifications.find((n) => n.title === '❌ PR checks failed');
  assert.ok(fail, 'failed Actions run on the PR head is reported');
  assert.match(fail.message, /acme\/web#5 · Add search\nCI run failed\./);
  const threadNotes = notifications.filter((n) => n.title === '💬 New open thread' && n.message.includes('acme/web#5'));
  assert.equal(threadNotes.length, 1, 'only unresolved threads from others');
  assert.match(threadNotes[0].message, /@rev: Rename this/);
  assert.ok(notifications.some((n) => n.title === '👍 PR approved' && /Approved by @rev/.test(n.message)));
  w = (await store.get('watches'))[key];
  assert.ok(w.relatedPipelines?.includes(501));

  gh.pr = { ...gh.pr, state: 'closed', merged_at: '2025-01-02T00:00:00Z', merge_commit_sha: 'gm1' };
  gh.runs.push({ id: 502, workflow_id: 2, name: 'Deploy', status: 'in_progress', conclusion: null, head_sha: 'gm1', head_branch: 'main', event: 'push' });
  await runPollTick();
  w = (await store.get('watches'))[key];
  assert.equal(w.stage, 'on_master');
  assert.equal(w.pipeline?.id, 502);
  assert.equal(w.pipeline?.status, 'running');
  assert.match(stageText(w, (await store.get('repos'))['gh:acme/web']).text, /On main · checks running/);
  assert.ok(notifications.some((n) => n.title === 'Merged into main'));

  gh.runs.find((r) => r.id === 502)!.status = 'completed';
  gh.runs.find((r) => r.id === 502)!.conclusion = 'success';
  await runPollTick();
  assert.equal((await store.get('watches'))[key], undefined, 'finished');
  const last = notifications.at(-1)!;
  assert.equal(last.title, '✅ Deployed');
  assert.match(last.message, /Deploy run on main passed\./);
  const [done] = await historyDb.table('mrHistory').recent('by_finishedAt', 1);
  assert.equal(done.key, key);
  assert.ok(coversPipeline(done, 'github', 'acme/web', 502));
  assert.ok(coversPipeline(done, 'github', 'ACME/Web', 502), 'GitHub paths compare case-insensitively');
});

test('GitHub: watching an Actions run reports failed job names', async () => {
  gh.runs.push({ id: 600, workflow_id: 3, name: 'E2E', status: 'in_progress', conclusion: null, head_sha: 'h9', head_branch: 'feat-x', event: 'push' });
  const res = await watchPipeline(new GitHubClient('https://github.com'), 'acme/web', 600);
  assert.equal(res.key, 'gh:acme/web#600');
  assert.match(res.message, /Run is running/);

  gh.runs.find((r) => r.id === 600)!.status = 'completed';
  gh.runs.find((r) => r.id === 600)!.conclusion = 'failure';
  await runPollTick();
  const last = notifications.at(-1)!;
  assert.equal(last.title, '❌ Run failed');
  assert.match(last.message, /Failed: test/);
  assert.match(last.message, /E2E run/);
});

test('GitHub: auto-merge uses GraphQL, merges directly when ready, and explains blocks', async () => {
  const client = new GitHubClient('https://github.com');
  const base = { ...(await client.changeRequest('acme/web', 5)), state: 'open' as const };

  assert.deepEqual(await client.enableAutoMerge('acme/web', { ...base, mergeStatus: 'blocked' }), { kind: 'set' });
  assert.ok(gh.calls.some((c) => c === 'POST /graphql'));

  gh.autoMergeError = 'Pull request Auto merge is not allowed for this repository';
  const off = await client.enableAutoMerge('acme/web', { ...base, mergeStatus: 'blocked' });
  assert.equal(off.kind, 'blocked');
  assert.match(off.kind === 'blocked' ? off.reason : '', /turned off/);
  gh.autoMergeError = null;

  assert.deepEqual(await client.enableAutoMerge('acme/web', { ...base, mergeStatus: 'dirty' }), {
    kind: 'blocked',
    reason: 'has merge conflicts',
    code: 'dirty',
  });
  assert.deepEqual(await client.enableAutoMerge('acme/web', { ...base, mergeStatus: 'unknown' }), { kind: 'pending' });

  const callsBefore = gh.calls.length;
  assert.deepEqual(await client.enableAutoMerge('acme/web', { ...base, mergeStatus: 'clean' }), { kind: 'merged' });
  assert.ok(gh.calls.slice(callsBefore).includes('PUT /repos/acme/web/pulls/5/merge'));
});

test('CI roll-up: failures win, then anything running, then success', () => {
  assert.equal(rollUpStatuses(['success', 'failed', 'running']), 'failed');
  assert.equal(rollUpStatuses(['success', 'running']), 'running');
  assert.equal(rollUpStatuses(['success', 'skipped']), 'success');
  assert.equal(rollUpStatuses(['skipped']), 'skipped');
  assert.equal(rollUpStatuses(['success', 'manual']), 'manual');
});

test('parses MR, PR, pipeline and Actions run URLs to the right provider', () => {
  const providers = hydrateSettings({}).providers;
  assert.deepEqual(parseTarget('https://github.com/acme/web/pull/5/files', providers), {
    provider: 'github',
    kind: 'mr',
    projectPath: 'acme/web',
    id: 5,
    origin: 'https://github.com',
  });
  assert.equal(parseTarget('https://github.com/acme/web/actions/runs/42/job/7', providers)?.kind, 'pipeline');
  assert.equal(parseTarget('https://github.com/acme/web/actions/runs/42/job/7', providers)?.id, 42);
  assert.equal(parseTarget('https://gitlab.com/g/sub/app/-/merge_requests/3', providers)?.projectPath, 'g/sub/app');
  assert.equal(parseTarget('https://github.com/acme/web/issues/5', providers), null);

  const ghe = { ...providers, github: { baseUrl: 'https://git.corp', oauthClientId: '' } };
  assert.equal(parseTarget('https://git.corp/team/api/pull/9', ghe)?.provider, 'github');
  assert.equal(parseTarget('https://code.example/g/app/-/pipelines/1', providers)?.provider, 'gitlab', 'unknown hosts fall back to path shape');
});

test('settings from before multi-provider support move into providers.gitlab', () => {
  const s = hydrateSettings({ baseUrl: 'https://git.corp', oauthClientId: 'abc', pollMinutes: 3 });
  assert.deepEqual(s.providers.gitlab, { baseUrl: 'https://git.corp', oauthClientId: 'abc' });
  assert.equal(s.providers.github.baseUrl, 'https://github.com');
  assert.equal(s.pollMinutes, 3);
  assert.equal('baseUrl' in s, false);
});

test('promotion is off by default: a merge into develop is deployed once develop CI passes', async () => {
  const { createDefaultRule } = await import('../src/shared/rules');
  assert.equal(createDefaultRule().autoPromote, 'off');

  await store.update('repos', (all) => {
    delete all[PID];
  });
  state.feature = { iid: 1, state: 'merged' as unknown as 'opened', target_branch: 'develop', merge_commit_sha: 'f7' };
  state.pipelines.push({ id: 700, status: 'running', ref: 'develop', sha: 'f7' });

  const w = glWatch(mrJson(1, state.feature), 'off');
  await catchUpWatch(new GitLabClient('https://gitlab.com'), w);
  assert.equal((await store.get('repos'))[PID].promotion, null, 'detection never enables promotion');
  assert.equal(w.stage, 'on_master', 'tracks the branch the MR merged into');
  assert.equal(w.pipeline?.id, 700);
  assert.match(stageText(w, (await store.get('repos'))[PID]).text, /On develop · pipeline running/);

  state.pipelines.find((p) => p.id === 700)!.status = 'success';
  const res = await catchUpWatch(new GitLabClient('https://gitlab.com'), w);
  assert.equal(res.finished, true);
  assert.equal(w.stage, 'done');
  assert.equal(stageText(w).text, 'Deployed');
  assert.ok(w.log.some((l) => l.text === '✅ Deployed'));
});

test('target branch detection ranks by use, breaks ties by recency, and suggests the branches covering most work', async () => {
  const { rankTargetBranches } = await import('../src/domain/target-branches');
  const at = (d: number) => `2025-01-${String(d).padStart(2, '0')}T00:00:00Z`;
  const change = (targetBranch: string, d: number) => ({ projectPath: 'g/app', targetBranch, createdAt: at(d) });

  const stats = rankTargetBranches([
    ...Array.from({ length: 8 }, (_, i) => change('dev', i + 1)),
    change('main', 20),
    change('hotfix', 21),
  ]);
  assert.deepEqual(stats.ranked.map((r) => r.branch), ['dev', 'hotfix', 'main'], 'ties go to the most recent');
  assert.deepEqual(stats.suggested, ['dev'], 'dev alone covers 80%');
  assert.equal(stats.sample, 10);

  assert.deepEqual(rankTargetBranches([]).suggested, [], 'no history means any branch');
});

test('discovery skips MRs / PRs into branches the repo does not target, until the targets are edited', async () => {
  const { repoAllowsTarget } = await import('../src/domain/repo-config');
  const cfg = { projectId: 1, path: 'g/x', deployBranch: 'main', promotion: null };
  assert.equal(repoAllowsTarget({ ...cfg, targetBranches: ['dev'] }, 'dev'), true);
  assert.equal(repoAllowsTarget({ ...cfg, targetBranches: ['dev'] }, 'main'), false);
  assert.equal(repoAllowsTarget({ ...cfg, targetBranches: [] }, 'main'), true, 'empty means any');
  assert.equal(repoAllowsTarget(cfg, 'main'), true, 'not detected yet means any');

  await store.update('repos', (all) => {
    all['gh:acme/web'] = { ...all['gh:acme/web'], targetBranches: ['release'] };
  });
  gh.pr = { ...gh.pr, number: 9, state: 'open', merged_at: null, html_url: 'https://github.com/acme/web/pull/9' };
  await store.update('lastDiscovery', (all) => {
    delete all.github;
  });
  await runPollTick();
  assert.equal((await store.get('watches'))['gh:acme/web!9'], undefined, 'PR into main skipped for a release-only repo');

  await store.update('repos', (all) => {
    all['gh:acme/web'] = { ...all['gh:acme/web'], targetBranches: ['main', 'release'] };
  });
  await store.update('lastDiscovery', (all) => {
    delete all.github;
  });
  await runPollTick();
  assert.ok((await store.get('watches'))['gh:acme/web!9'], 'picked up once main is a target of that repo');
});
