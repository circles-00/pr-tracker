import { storage } from '../platform/storage';
import { DEFAULT_REQUIRED_APPROVALS } from '../shared/constants';
import type { ProjectId } from '../shared/providers';
import { projectPathOf } from '../shared/target';
import type {
  GitLabApprovals,
  GitLabDiscussion,
  GitLabMergeRequest,
  GitLabPipeline,
  GitLabProject,
  Me,
} from '../shared/types';
import { ApiClient, isStatus, ProviderError, type Query } from './http';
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

const TRANSIENT_MERGE_STATUSES: ReadonlySet<string> = new Set([
  'checking',
  'unchecked',
  'preparing',
  'approvals_syncing',
  'ci_must_pass',
  'ci_still_running',
  'mergeable',
]);

const BLOCKED_REASONS: Record<string, string> = {
  not_approved: 'needs approval',
  requested_changes: 'changes requested',
  conflict: 'has merge conflicts',
  need_rebase: 'needs a rebase',
  draft_status: 'is a draft',
  discussions_not_resolved: 'has unresolved threads',
  blocked_status: 'is blocked by another MR',
  external_status_checks: 'external status checks failing',
  jira_association_missing: 'missing Jira issue',
  not_open: 'is not open',
};

function toPipeline(p: GitLabPipeline): Pipeline {
  return { id: p.id, status: p.status, ref: p.ref, sha: p.sha, webUrl: p.web_url };
}

export function toChangeRequest(mr: GitLabMergeRequest): ChangeRequest {
  return {
    projectId: mr.project_id,
    projectPath: projectPathOf(mr),
    number: mr.iid,
    title: mr.title,
    state: mr.state === 'merged' ? 'merged' : mr.state === 'closed' ? 'closed' : 'open',
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    webUrl: mr.web_url,
    headSha: mr.sha,
    mergeSha: mr.merge_commit_sha ?? mr.squash_commit_sha ?? null,
    draft: Boolean(mr.draft),
    autoMergeEnabled: Boolean(mr.merge_when_pipeline_succeeds),
    author: mr.author.username,
    mergeStatus: mr.detailed_merge_status,
    headPipeline: mr.head_pipeline ? toPipeline(mr.head_pipeline) : null,
  };
}

export class GitLabClient extends ApiClient implements ProviderClient {
  constructor(baseUrl: string) {
    super('gitlab', `${baseUrl.replace(/\/+$/, '')}/api/v4`);
  }

  static async create(): Promise<GitLabClient> {
    const settings = await storage.get('settings');
    return new GitLabClient(settings.providers.gitlab.baseUrl);
  }

  private pid(project: ProjectId): string {
    return encodeURIComponent(project);
  }

  async me(): Promise<Me> {
    const user = await this.get<{ id: number; username: string; name: string; avatar_url: string }>('/user');
    return { id: user.id, username: user.username, name: user.name, avatarUrl: user.avatar_url };
  }

  async project(idOrPath: ProjectId): Promise<Project> {
    const p = await this.get<GitLabProject>(`/projects/${this.pid(idOrPath)}`);
    return { id: p.id, path: p.path_with_namespace, defaultBranch: p.default_branch, webUrl: p.web_url };
  }

  async changeRequest(project: ProjectId, iid: number): Promise<ChangeRequest> {
    return toChangeRequest(await this.get<GitLabMergeRequest>(`/projects/${this.pid(project)}/merge_requests/${iid}`));
  }

  async searchChangeRequests(q: SearchQuery): Promise<ChangeRequestHit[]> {
    const query: Query = {
      scope: 'all',
      per_page: 100,
      author_username: q.author,
      created_after: q.createdAfter,
      updated_after: q.updatedAfter,
      state: q.openOnly ? 'opened' : undefined,
    };
    const mrs = await this.get<GitLabMergeRequest[]>('/merge_requests', query);
    return mrs.map(toChangeRequest);
  }

  async recentRepoChanges(project: ProjectId, limit: number): Promise<RecentChange[]> {
    const mrs = await this.get<GitLabMergeRequest[]>(`/projects/${this.pid(project)}/merge_requests`, {
      state: 'all',
      order_by: 'created_at',
      sort: 'desc',
      per_page: limit,
    });
    return mrs.map((mr) => ({ projectPath: projectPathOf(mr), targetBranch: mr.target_branch, createdAt: mr.created_at }));
  }

  async openChangeRequestsBetween(project: ProjectId, source: string, target: string): Promise<ChangeRequest[]> {
    const mrs = await this.get<GitLabMergeRequest[]>(`/projects/${this.pid(project)}/merge_requests`, {
      state: 'opened',
      source_branch: source,
      target_branch: target,
    });
    return mrs.map(toChangeRequest);
  }

  async createChangeRequest(
    project: ProjectId,
    opts: { source: string; target: string; title: string },
  ): Promise<ChangeRequest> {
    const mr = await this.post<GitLabMergeRequest>(`/projects/${this.pid(project)}/merge_requests`, {
      source_branch: opts.source,
      target_branch: opts.target,
      title: opts.title,
      remove_source_branch: false,
    });
    return toChangeRequest(mr);
  }

  async enableAutoMerge(project: ProjectId, cr: ChangeRequest): Promise<AutoMergeResult> {
    try {
      const res = await this.put<GitLabMergeRequest>(`/projects/${this.pid(project)}/merge_requests/${cr.number}/merge`, {
        auto_merge: true,
        merge_when_pipeline_succeeds: true,
        should_remove_source_branch: false,
        sha: cr.headSha,
      });

      if (res.state === 'merged') return { kind: 'merged' };
      return res.merge_when_pipeline_succeeds ? { kind: 'set' } : { kind: 'pending' };
    } catch (err) {
      if (!isStatus(err, 401, 403, 405, 406, 409, 422)) throw err;

      const status = cr.mergeStatus ?? 'unknown';
      if (err.status !== 403 && TRANSIENT_MERGE_STATUSES.has(status)) return { kind: 'pending' };

      return {
        kind: 'blocked',
        reason: err.status === 403 ? 'you lack permission to merge' : (BLOCKED_REASONS[status] ?? status),
        code: `${status}-${err.status}`,
      };
    }
  }

  async branchHead(project: ProjectId, name: string): Promise<string> {
    const branch = await this.get<{ name: string; commit: { id: string } }>(
      `/projects/${this.pid(project)}/repository/branches/${encodeURIComponent(name)}`,
    );
    return branch.commit.id;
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
      const res = await this.get<{ id: string }>(`/projects/${this.pid(project)}/repository/merge_base`, {
        'refs[]': [ancestor, descendant],
      });
      return res.id === ancestor;
    } catch (err) {
      if (isStatus(err, 404, 400)) return false;
      throw err;
    }
  }

  async commitTitle(project: ProjectId, sha: string): Promise<string | null> {
    const commit = await this.get<{ title: string }>(
      `/projects/${this.pid(project)}/repository/commits/${encodeURIComponent(sha)}`,
    );
    return commit.title ?? null;
  }

  async headPipeline(_project: ProjectId, cr: ChangeRequest): Promise<Pipeline | null> {
    return cr.headPipeline ?? null;
  }

  private pipelines(project: ProjectId, query: Query): Promise<GitLabPipeline[]> {
    return this.get<GitLabPipeline[]>(`/projects/${this.pid(project)}/pipelines`, { per_page: 20, ...query });
  }

  async pipelineForCommit(project: ProjectId, ref: string, sha: string): Promise<Pipeline | null> {
    const [pipe] = await this.pipelines(project, { ref, sha });
    return pipe ? toPipeline(pipe) : null;
  }

  async latestSuccessfulPipeline(project: ProjectId, ref: string): Promise<Pipeline | null> {
    const [pipe] = await this.pipelines(project, { ref, status: 'success', per_page: 1 });
    return pipe ? toPipeline(pipe) : null;
  }

  async pipeline(project: ProjectId, id: number): Promise<Pipeline> {
    return toPipeline(await this.get<GitLabPipeline>(`/projects/${this.pid(project)}/pipelines/${id}`));
  }

  async failedJobs(project: ProjectId, pipelineId: number): Promise<string[]> {
    const jobs = await this.get<{ name: string; stage: string }[]>(
      `/projects/${this.pid(project)}/pipelines/${pipelineId}/jobs`,
      { 'scope[]': 'failed', per_page: 100 },
    );
    return jobs.map((j) => j.name);
  }

  async openThreads(project: ProjectId, iid: number, webUrl: string): Promise<OpenThread[]> {
    const discussions = await this.get<GitLabDiscussion[]>(
      `/projects/${this.pid(project)}/merge_requests/${iid}/discussions`,
      { per_page: 100 },
    );

    const threads: OpenThread[] = [];
    for (const discussion of discussions) {
      if (discussion.individual_note) continue;

      const note = discussion.notes.find((n) => !n.system && n.resolvable && !n.resolved);
      if (!note) continue;

      threads.push({ id: discussion.id, author: note.author.username, body: note.body, url: `${webUrl}#note_${note.id}` });
    }

    return threads;
  }

  async approvals(project: ProjectId, iid: number): Promise<Approvals | null> {
    let data: GitLabApprovals;
    try {
      data = await this.get<GitLabApprovals>(`/projects/${this.pid(project)}/merge_requests/${iid}/approvals`);
    } catch (err) {
      if (isStatus(err, 403, 404)) return null;
      throw err;
    }

    const approvers = data.approved_by.map((entry) => entry.user.username);
    const required = data.approvals_required > 0 ? data.approvals_required : DEFAULT_REQUIRED_APPROVALS;
    const satisfied =
      data.approvals_required > 0 ? data.approved && approvers.length >= required : approvers.length >= required;

    return { approvers, required, satisfied };
  }
}

