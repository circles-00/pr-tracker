import type { ProjectId, ProviderId } from '../shared/providers';
import type { Me } from '../shared/types';

export type ChangeRequestState = 'open' | 'merged' | 'closed';

/** A GitLab merge request or a GitHub pull request. */
export interface ChangeRequest {
  projectId: ProjectId;
  projectPath: string;
  number: number;
  title: string;
  state: ChangeRequestState;
  sourceBranch: string;
  targetBranch: string;
  webUrl: string;
  headSha: string;
  /** The commit that landed on the target branch, when the provider knows it. */
  mergeSha: string | null;
  draft: boolean;
  autoMergeEnabled: boolean;
  author: string;
  mergeStatus?: string;
  nodeId?: string;
  /** GitLab ships this inline with the MR; GitHub needs a separate lookup. */
  headPipeline?: Pipeline | null;
}

/** Search hits: enough to identify a change request. GitHub search results lack branches. */
export type ChangeRequestHit = Pick<ChangeRequest, 'projectId' | 'projectPath' | 'number' | 'state'> &
  Partial<ChangeRequest>;

/**
 * A GitLab pipeline, a GitHub Actions run, or a roll-up of every run / check on a commit.
 * `status` uses GitLab's vocabulary: success, failed, canceled, skipped, manual, running, pending.
 */
export interface Pipeline {
  id: number;
  status: string;
  ref: string;
  sha: string;
  webUrl: string;
  title?: string;
  label?: string;
  /** Other run ids that make up this roll-up, so their pages map back to the watch. */
  memberIds?: number[];
}

export interface Project {
  id: ProjectId;
  path: string;
  defaultBranch: string;
  webUrl: string;
}

export interface OpenThread {
  id: string;
  author: string;
  body: string;
  url: string;
}

export interface Approvals {
  approvers: string[];
  required: number;
  satisfied: boolean;
}

export type AutoMergeResult =
  | { kind: 'set' }
  | { kind: 'merged' }
  /** Not possible yet for a reason that usually clears on its own (mergeability still computing). */
  | { kind: 'pending' }
  | { kind: 'blocked'; reason: string; code: string };

/** Enough of a recent MR / PR to learn which branches someone usually targets. */
export interface RecentChange {
  projectPath: string;
  targetBranch: string;
  createdAt: string;
}

export interface SearchQuery {
  author: string;
  createdAfter?: string;
  updatedAfter?: string;
  openOnly?: boolean;
}

export interface ProviderClient {
  readonly provider: ProviderId;

  clearCache(): void;
  me(): Promise<Me>;
  project(idOrPath: ProjectId): Promise<Project>;

  changeRequest(project: ProjectId, number: number): Promise<ChangeRequest>;
  searchChangeRequests(query: SearchQuery): Promise<ChangeRequestHit[]>;
  /** The project's most recent MRs / PRs by anyone, newest first, to learn where work usually lands. */
  recentRepoChanges(project: ProjectId, limit: number): Promise<RecentChange[]>;
  openChangeRequestsBetween(project: ProjectId, source: string, target: string): Promise<ChangeRequest[]>;
  createChangeRequest(project: ProjectId, opts: { source: string; target: string; title: string }): Promise<ChangeRequest>;
  enableAutoMerge(project: ProjectId, cr: ChangeRequest): Promise<AutoMergeResult>;

  branchHead(project: ProjectId, name: string): Promise<string>;
  branchExists(project: ProjectId, name: string): Promise<boolean>;
  isAncestor(project: ProjectId, ancestor: string, descendant: string): Promise<boolean>;
  commitTitle(project: ProjectId, sha: string): Promise<string | null>;

  headPipeline(project: ProjectId, cr: ChangeRequest): Promise<Pipeline | null>;
  pipelineForCommit(project: ProjectId, ref: string, sha: string): Promise<Pipeline | null>;
  latestSuccessfulPipeline(project: ProjectId, ref: string): Promise<Pipeline | null>;
  pipeline(project: ProjectId, id: number): Promise<Pipeline>;
  failedJobs(project: ProjectId, pipelineId: number): Promise<string[]>;

  openThreads(project: ProjectId, number: number, webUrl: string): Promise<OpenThread[]>;
  /** `null` when the provider will not say (missing permission or feature). */
  approvals(project: ProjectId, number: number): Promise<Approvals | null>;
}
