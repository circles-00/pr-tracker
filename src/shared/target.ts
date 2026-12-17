import { originOf, PROVIDERS, providerOf, samePath, type ProviderId } from './providers';
import type { GitLabMergeRequest, Settings, Watch } from './types';

export interface Target {
  provider: ProviderId;
  kind: 'mr' | 'pipeline';
  projectPath: string;
  id: number;
  origin: string;
}

const GITLAB_RE = /^\/(.+?)\/-\/(merge_requests|pipelines)\/(\d+)/;
const GITHUB_RE = /^\/([^/]+\/[^/]+)\/(pull|actions\/runs)\/(\d+)/;

function matchFor(provider: ProviderId, pathname: string): Omit<Target, 'origin'> | null {
  if (provider === 'gitlab') {
    const m = pathname.match(GITLAB_RE);
    if (!m) return null;
    return { provider, kind: m[2] === 'pipelines' ? 'pipeline' : 'mr', projectPath: decodeURIComponent(m[1]), id: Number(m[3]) };
  }

  if (pathname.includes('/-/')) return null;
  const m = pathname.match(GITHUB_RE);
  if (!m) return null;
  return { provider, kind: m[2] === 'pull' ? 'mr' : 'pipeline', projectPath: decodeURIComponent(m[1]), id: Number(m[3]) };
}

/** The provider whose configured host serves `origin`, falling back to the public hosts. */
export function providerForOrigin(origin: string, providers?: Settings['providers']): ProviderId | null {
  if (providers) {
    const configured = PROVIDERS.find((p) => originOf(providers[p].baseUrl) === origin);
    if (configured) return configured;
  }

  if (origin === 'https://gitlab.com') return 'gitlab';
  if (origin === 'https://github.com') return 'github';
  return null;
}

/**
 * Parses an MR / PR / pipeline / Actions run URL. The provider comes from the URL's host when it
 * matches a configured one, otherwise from the shape of the path (`/-/` only exists on GitLab).
 */
export function parseTarget(url: string, providers?: Settings['providers']): Target | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const known = providerForOrigin(parsed.origin, providers);
  if (known) {
    const hit = matchFor(known, parsed.pathname);
    return hit ? { ...hit, origin: parsed.origin } : null;
  }

  const hit = matchFor('gitlab', parsed.pathname) ?? matchFor('github', parsed.pathname);
  return hit ? { ...hit, origin: parsed.origin } : null;
}

export function describeTarget(target: Pick<Target, 'provider' | 'kind' | 'projectPath' | 'id'>): string {
  const repo = target.projectPath.split('/').pop();
  if (target.kind === 'mr') return `${repo}${target.provider === 'github' ? '#' : '!'}${target.id}`;
  return `${repo} ${target.provider === 'github' ? 'run' : 'pipeline'} #${target.id}`;
}

export function coversPipeline(watch: Watch, provider: ProviderId, projectPath: string, pipelineId: number): boolean {
  if (providerOf(watch) !== provider || !samePath(provider, watch.projectPath, projectPath)) return false;

  return watch.pipeline?.id === pipelineId || Boolean(watch.relatedPipelines?.includes(pipelineId));
}

export function projectPathOf(mr: GitLabMergeRequest): string {
  if (mr.references?.full) return mr.references.full.split('!')[0];

  return new URL(mr.web_url).pathname.replace(/^\//, '').split('/-/')[0];
}
