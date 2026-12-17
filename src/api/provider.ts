import type { ProjectId, ProviderId } from '../shared/providers';
import type { Me } from '../shared/types';

export type ChangeRequestState = 'open' | 'merged' | 'closed';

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
  mergeSha: string | null;
  draft: boolean;
  autoMergeEnabled: boolean;
  author: string;
  mergeStatus?: string;
  nodeId?: string;
  headPipeline?: Pipeline | null;
}

export type ChangeRequestHit = Pick<ChangeRequest, 'projectId' | 'projectPath' | 'number' | 'state'> &
  Partial<ChangeRequest>;

// NOTE: `status` uses GitLab's vocabulary, also for GitHub runs.
export interface Pipeline {
  id: number;
  status: string;
  ref: string;
  sha: string;
  webUrl: string;
  title?: string;
  label?: string;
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
  | { kind: 'pending' }
  | { kind: 'blocked'; reason: string; code: string };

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
  approvals(project: ProjectId, number: number): Promise<Approvals | null>;
}
