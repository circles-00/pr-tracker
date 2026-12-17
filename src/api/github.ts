import { storage } from '../platform/storage';
import { DEFAULT_REQUIRED_APPROVALS } from '../shared/constants';
import type { ProjectId } from '../shared/providers';
import type { Me } from '../shared/types';
import { ApiClient, isStatus, ProviderError } from './http';
import type {
  Approvals,
  AutoMergeResult,
  ChangeRequest,
  ChangeRequestHit,
  OpenThread,
  Pipeline,
  RecentChange,
  Project,
  ProviderClient,
  SearchQuery,
} from './provider';

interface GhRepo {
  id: number;
  full_name: string;
  default_branch: string;
  html_url: string;
}

interface GhPull {
  number: number;
  node_id: string;
  title: string;
  state: 'open' | 'closed';
  draft?: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  mergeable_state?: string;
  auto_merge: unknown;
  html_url: string;
  user: { login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string; repo: { full_name: string } };
}

interface GhSearchItem {
  number: number;
  title: string;
  state: 'open' | 'closed';
  html_url: string;
  repository_url: string;
  pull_request?: { merged_at: string | null };
}

interface GhRun {
  id: number;
  name: string | null;
  display_title?: string;
  workflow_id: number;
  status: string | null;
  conclusion: string | null;
  head_branch: string | null;
  head_sha: string;
  html_url: string;
  created_at: string;
}

interface GhCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
}

interface PrActivity {
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  latestOpinionatedReviews: { nodes: { state: string; author: { login: string } | null }[] };
  reviewThreads: {
    nodes: {
      id: string;
      isResolved: boolean;
      comments: { nodes: { body: string; url: string; author: { login: string } | null }[] };
    }[];
  };
}

const PR_ACTIVITY_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewDecision
      latestOpinionatedReviews(first: 50, writersOnly: true) { nodes { state author { login } } }
      reviewThreads(first: 100) {
        nodes { id isResolved comments(first: 1) { nodes { body url author { login } } } }
      }
    }
  }
}`;

// REST search hits carry no base branch; GraphQL search returns it in one call.
const RECENT_PRS_QUERY = `
query($q: String!, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first) {
    nodes { ... on PullRequest { baseRefName createdAt repository { nameWithOwner } } }
  }
}`;

const ENABLE_AUTO_MERGE = `
mutation($id: ID!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: MERGE }) {
    pullRequest { autoMergeRequest { enabledAt } }
  }
}`;

/** States where GitHub will merge right away, so there is nothing to wait for. */
const DIRECT_MERGE_STATES: ReadonlySet<string> = new Set(['clean', 'unstable', 'has_hooks']);

const BLOCKED_STATES: Record<string, string> = {
  dirty: 'has merge conflicts',
  behind: 'is behind its base branch',
  draft: 'is a draft',
};

/** Maps an Actions run or check run onto GitLab's pipeline status vocabulary. */
export function normalizeRunStatus(status: string | null, conclusion: string | null): string {
  switch (status) {
    case 'completed':
      switch (conclusion) {
        case 'success':
        case 'neutral':
          return 'success';
        case 'skipped':
          return 'skipped';
        case 'cancelled':
        case 'stale':
          return 'canceled';
        case 'action_required':
          return 'manual';
        default:
          return 'failed';
      }
    case 'in_progress':
      return 'running';
    case 'waiting':
    case 'action_required':
      return 'manual';
    default:
      return 'pending';
  }
}

/** One status for many runs: any failure wins, then anything still going, then manual gates. */
export function rollUpStatuses(statuses: string[]): string {
  if (!statuses.length) return 'pending';
  if (statuses.includes('failed')) return 'failed';
  if (statuses.some((s) => s === 'running' || s === 'pending')) return 'running';
  if (statuses.includes('manual')) return 'manual';
  if (statuses.includes('canceled')) return 'canceled';
  if (statuses.every((s) => s === 'skipped')) return 'skipped';
  return 'success';
}

function toChangeRequest(pr: GhPull): ChangeRequest {
  return {
    projectId: pr.base.repo.full_name,
    projectPath: pr.base.repo.full_name,
    number: pr.number,
    title: pr.title,
    state: pr.merged_at ? 'merged' : pr.state === 'open' ? 'open' : 'closed',
    sourceBranch: pr.head.ref,
    targetBranch: pr.base.ref,
    webUrl: pr.html_url,
    headSha: pr.head.sha,
    mergeSha: pr.merged_at ? pr.merge_commit_sha : null,
    draft: Boolean(pr.draft),
    autoMergeEnabled: Boolean(pr.auto_merge),
    author: pr.user?.login ?? '',
    mergeStatus: pr.mergeable_state,
    nodeId: pr.node_id,
  };
}

/** GitHub's search syntax rejects fractional seconds. */
function searchDate(iso: string): string {
  return iso.replace(/\.\d+Z$/, 'Z');
}

/** Latest run per workflow: re-triggers of the same workflow should not count twice. */
function latestPerWorkflow(runs: GhRun[]): GhRun[] {
  const byWorkflow = new Map<number, GhRun>();
  for (const run of runs) {
    const existing = byWorkflow.get(run.workflow_id);
    if (!existing || run.created_at > existing.created_at) byWorkflow.set(run.workflow_id, run);
  }
  return [...byWorkflow.values()];
}

export class GitHubClient extends ApiClient implements ProviderClient {
  private readonly webBase: string;
  private readonly graphqlUrl: string;

  constructor(baseUrl: string) {
    const web = baseUrl.replace(/\/+$/, '');
    const isDotCom = new URL(web).host === 'github.com';
    super('github', isDotCom ? 'https://api.github.com' : `${web}/api/v3`);
    this.webBase = web;
    this.graphqlUrl = isDotCom ? 'https://api.github.com/graphql' : `${web}/api/graphql`;
  }

  static async create(): Promise<GitHubClient> {
    const settings = await storage.get('settings');
    return new GitHubClient(settings.providers.github.baseUrl);
  }

  protected override defaultHeaders(): Record<string, string> {
    return { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  }

  private repo(project: ProjectId): string {
    return `/repos/${String(project).split('/').map(encodeURIComponent).join('/')}`;
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.post<{ data?: T; errors?: { message: string; type?: string }[] }>(this.graphqlUrl, {
      query,
      variables,
    });

    if (res.errors?.length) {
      const forbidden = res.errors.some((e) => e.type === 'FORBIDDEN');
      throw new ProviderError(forbidden ? 403 : 422, res.errors.map((e) => e.message).join('; '), res.errors);
    }

    if (!res.data) throw new ProviderError(500, 'GitHub GraphQL returned no data');
    return res.data;
  }

  async me(): Promise<Me> {
    const user = await this.get<{ id: number; login: string; name: string | null; avatar_url: string }>('/user');
    return { id: user.id, username: user.login, name: user.name || user.login, avatarUrl: user.avatar_url };
  }

  async project(idOrPath: ProjectId): Promise<Project> {
    const repo = await this.get<GhRepo>(this.repo(idOrPath));
    return { id: repo.full_name, path: repo.full_name, defaultBranch: repo.default_branch, webUrl: repo.html_url };
  }

  async changeRequest(project: ProjectId, number: number): Promise<ChangeRequest> {
    return toChangeRequest(await this.get<GhPull>(`${this.repo(project)}/pulls/${number}`));
  }

  async searchChangeRequests(q: SearchQuery): Promise<ChangeRequestHit[]> {
    const terms = ['is:pr', `author:${q.author}`];
    if (q.openOnly) terms.push('is:open');
    if (q.createdAfter) terms.push(`created:>=${searchDate(q.createdAfter)}`);
    if (q.updatedAfter) terms.push(`updated:>=${searchDate(q.updatedAfter)}`);

    const res = await this.get<{ items: GhSearchItem[] }>('/search/issues', {
      q: terms.join(' '),
      sort: 'updated',
      order: 'desc',
      per_page: 100,
    });

    return res.items.map((item) => {
      const path = item.repository_url.split('/repos/')[1] ?? '';
      return {
        projectId: path,
        projectPath: path,
        number: item.number,
        title: item.title,
        webUrl: item.html_url,
        state: item.pull_request?.merged_at ? 'merged' : item.state === 'open' ? 'open' : 'closed',
      };
    });
  }

  async recentChangeRequests(author: string, limit: number): Promise<RecentChange[]> {
    const data = await this.graphql<{
      search: { nodes: ({ baseRefName?: string; createdAt?: string; repository?: { nameWithOwner: string } } | null)[] };
    }>(RECENT_PRS_QUERY, { q: `is:pr author:${author} sort:created-desc`, first: Math.min(limit, 100) });

    return data.search.nodes.flatMap((n) =>
      n?.baseRefName && n.repository
        ? [{ projectPath: n.repository.nameWithOwner, targetBranch: n.baseRefName, createdAt: n.createdAt ?? '' }]
        : [],
    );
  }

  async openChangeRequestsBetween(project: ProjectId, source: string, target: string): Promise<ChangeRequest[]> {
    const owner = String(project).split('/')[0];
    const pulls = await this.get<GhPull[]>(`${this.repo(project)}/pulls`, {
      state: 'open',
      head: `${owner}:${source}`,
      base: target,
    });
    return pulls.map(toChangeRequest);
  }

  async createChangeRequest(
    project: ProjectId,
    opts: { source: string; target: string; title: string },
  ): Promise<ChangeRequest> {
    try {
      const pr = await this.post<GhPull>(`${this.repo(project)}/pulls`, {
        title: opts.title,
        head: opts.source,
        base: opts.target,
        body: '',
      });
      return toChangeRequest(pr);
    } catch (err) {
      // Same meaning as GitLab's 409: someone opened this PR in the meantime.
      if (isStatus(err, 422) && /already exists/i.test(err.message)) {
        throw new ProviderError(409, err.message, err.body);
      }
      throw err;
    }
  }

  async enableAutoMerge(project: ProjectId, cr: ChangeRequest): Promise<AutoMergeResult> {
    const state = cr.mergeStatus ?? 'unknown';

    if (DIRECT_MERGE_STATES.has(state)) return this.mergeNow(project, cr);
    if (state === 'unknown') return { kind: 'pending' };
    if (BLOCKED_STATES[state]) return { kind: 'blocked', reason: BLOCKED_STATES[state], code: state };
    if (!cr.nodeId) return { kind: 'pending' };

    try {
      await this.graphql(ENABLE_AUTO_MERGE, { id: cr.nodeId });
      return { kind: 'set' };
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;

      if (/(clean|unstable) status/i.test(err.message)) return this.mergeNow(project, cr);
      if (err.status === 403 || /not accessible|permission/i.test(err.message)) {
        return { kind: 'blocked', reason: 'you lack permission to merge', code: 'forbidden' };
      }
      if (/auto.?merge is not allowed|not allowed for this repository/i.test(err.message)) {
        return { kind: 'blocked', reason: 'auto-merge is turned off in the repository settings', code: 'automerge-off' };
      }

      return { kind: 'blocked', reason: err.message, code: `graphql-${state}` };
    }
  }

  private async mergeNow(project: ProjectId, cr: ChangeRequest): Promise<AutoMergeResult> {
    try {
      // A merge commit keeps the source branch's commits reachable, which promotion tracking relies on.
      await this.put(`${this.repo(project)}/pulls/${cr.number}/merge`, { merge_method: 'merge', sha: cr.headSha });
      return { kind: 'merged' };
    } catch (err) {
      if (isStatus(err, 409)) return { kind: 'pending' };
      if (isStatus(err, 403)) return { kind: 'blocked', reason: 'you lack permission to merge', code: 'forbidden' };
      if (isStatus(err, 405, 422)) {
        const detail = (err.body as { message?: string } | undefined)?.message ?? 'cannot be merged';
        return { kind: 'blocked', reason: detail.replace(/\.$/, '').toLowerCase(), code: `merge-${err.status}` };
      }
      throw err;
    }
  }

  async branchHead(project: ProjectId, name: string): Promise<string> {
    const branch = await this.get<{ commit: { sha: string } }>(`${this.repo(project)}/branches/${encodeURIComponent(name)}`);
    return branch.commit.sha;
  }

  branchExists(project: ProjectId, name: string): Promise<boolean> {
    return this.branchHead(project, name).then(
      () => true,
      (err: unknown) => {
        if (isStatus(err, 404)) return false;
        throw err;
      },
    );
  }

  async isAncestor(project: ProjectId, ancestor: string, descendant: string): Promise<boolean> {
    if (ancestor === descendant) return true;

    try {
      const res = await this.get<{ status: string }>(
        `${this.repo(project)}/compare/${encodeURIComponent(ancestor)}...${encodeURIComponent(descendant)}`,
        { per_page: 1 },
      );
      return res.status === 'ahead' || res.status === 'identical';
    } catch (err) {
      if (isStatus(err, 404, 422)) return false;
      throw err;
    }
  }

  async commitTitle(project: ProjectId, sha: string): Promise<string | null> {
    const commit = await this.get<{ commit: { message: string } }>(`${this.repo(project)}/commits/${encodeURIComponent(sha)}`);
    return commit.commit.message.split('\n')[0] || null;
  }

  private async runs(project: ProjectId, query: Record<string, string | number>): Promise<GhRun[]> {
    const res = await this.get<{ workflow_runs: GhRun[] }>(`${this.repo(project)}/actions/runs`, { per_page: 50, ...query });
    return res.workflow_runs;
  }

  private rollUpRuns(runs: GhRun[], ref: string, sha: string): Pipeline | null {
    const latest = latestPerWorkflow(runs);
    if (!latest.length) return null;

    const statuses = latest.map((r) => normalizeRunStatus(r.status, r.conclusion));
    const status = rollUpStatuses(statuses);
    const rep = latest[statuses.indexOf(status)] ?? latest[statuses.findIndex((s) => s === 'pending')] ?? latest[0];

    return {
      id: rep.id,
      status,
      ref,
      sha,
      webUrl: rep.html_url,
      title: rep.display_title,
      label: latest.length === 1 ? `${rep.name ?? 'workflow'} run` : `${latest.length} workflow runs`,
      memberIds: latest.map((r) => r.id),
    };
  }

  /** Fallback for repos whose CI reports through checks or statuses instead of Actions. */
  private async commitChecks(project: ProjectId, ref: string, sha: string): Promise<Pipeline | null> {
    const ref_ = encodeURIComponent(sha);
    const [checks, combined] = await Promise.all([
      this.get<{ check_runs: GhCheckRun[] }>(`${this.repo(project)}/commits/${ref_}/check-runs`, { per_page: 100 }),
      this.get<{ state: string; statuses: { state: string; target_url: string | null }[] }>(
        `${this.repo(project)}/commits/${ref_}/status`,
      ),
    ]);

    const statuses = [
      ...checks.check_runs.map((c) => normalizeRunStatus(c.status, c.conclusion)),
      ...combined.statuses.map((s) =>
        s.state === 'success' ? 'success' : s.state === 'pending' ? 'running' : 'failed',
      ),
    ];
    if (!statuses.length) return null;

    const status = rollUpStatuses(statuses);
    const failing = checks.check_runs.find((c) => normalizeRunStatus(c.status, c.conclusion) === 'failed');

    return {
      id: Number.parseInt(sha.slice(0, 7), 16) || 1,
      status,
      ref,
      sha,
      webUrl: failing?.html_url ?? `${this.webBase}/${project}/commit/${sha}`,
      label: 'commit checks',
    };
  }

  async headPipeline(project: ProjectId, cr: ChangeRequest): Promise<Pipeline | null> {
    const runs = await this.runs(project, { head_sha: cr.headSha });
    return this.rollUpRuns(runs, cr.sourceBranch, cr.headSha) ?? this.commitChecks(project, cr.sourceBranch, cr.headSha);
  }

  async pipelineForCommit(project: ProjectId, ref: string, sha: string): Promise<Pipeline | null> {
    const runs = await this.runs(project, { head_sha: sha, branch: ref });
    return this.rollUpRuns(runs, ref, sha) ?? this.commitChecks(project, ref, sha);
  }

  async latestSuccessfulPipeline(project: ProjectId, ref: string): Promise<Pipeline | null> {
    const runs = await this.runs(project, { branch: ref, event: 'push', per_page: 60 });

    if (!runs.length) {
      const head = await this.branchHead(project, ref);
      const checks = await this.commitChecks(project, ref, head);
      return checks?.status === 'success' ? checks : null;
    }

    const bySha = new Map<string, GhRun[]>();
    for (const run of runs) {
      const group = bySha.get(run.head_sha) ?? [];
      group.push(run);
      bySha.set(run.head_sha, group);
    }

    for (const [sha, group] of [...bySha].slice(0, 10)) {
      const rolled = this.rollUpRuns(group, ref, sha);
      if (rolled?.status === 'success') return rolled;
    }

    return null;
  }

  async pipeline(project: ProjectId, id: number): Promise<Pipeline> {
    const run = await this.get<GhRun>(`${this.repo(project)}/actions/runs/${id}`);
    return {
      id: run.id,
      status: normalizeRunStatus(run.status, run.conclusion),
      ref: run.head_branch ?? '',
      sha: run.head_sha,
      webUrl: run.html_url,
      title: run.display_title,
      label: `${run.name ?? 'workflow'} run`,
    };
  }

  async failedJobs(project: ProjectId, runId: number): Promise<string[]> {
    const res = await this.get<{ jobs: { name: string; conclusion: string | null }[] }>(
      `${this.repo(project)}/actions/runs/${runId}/jobs`,
      { filter: 'latest', per_page: 100 },
    );
    return res.jobs.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out').map((j) => j.name);
  }

  private activity(project: ProjectId, number: number): Promise<PrActivity | null> {
    const [owner, name] = String(project).split('/');

    return this.memo(`activity:${project}#${number}`, async () => {
      const data = await this.graphql<{ repository: { pullRequest: PrActivity | null } | null }>(PR_ACTIVITY_QUERY, {
        owner,
        name,
        number,
      });
      return data.repository?.pullRequest ?? null;
    });
  }

  async openThreads(project: ProjectId, number: number, webUrl: string): Promise<OpenThread[]> {
    const pr = await this.activity(project, number);
    if (!pr) return [];

    return pr.reviewThreads.nodes.flatMap((thread) => {
      const first = thread.comments.nodes[0];
      if (thread.isResolved || !first) return [];
      return [{ id: thread.id, author: first.author?.login ?? 'ghost', body: first.body, url: first.url || webUrl }];
    });
  }

  async approvals(project: ProjectId, number: number): Promise<Approvals | null> {
    let pr: PrActivity | null;
    try {
      pr = await this.activity(project, number);
    } catch (err) {
      if (isStatus(err, 403, 404)) return null;
      throw err;
    }
    if (!pr) return null;

    const approvers = pr.latestOpinionatedReviews.nodes
      .filter((r) => r.state === 'APPROVED' && r.author)
      .map((r) => r.author!.login);

    // reviewDecision is null when branch protection does not require reviews.
    if (pr.reviewDecision === null) {
      return { approvers, required: DEFAULT_REQUIRED_APPROVALS, satisfied: approvers.length >= DEFAULT_REQUIRED_APPROVALS };
    }

    const satisfied = pr.reviewDecision === 'APPROVED';
    return { approvers, required: satisfied ? Math.max(approvers.length, 1) : approvers.length + 1, satisfied };
  }
}
