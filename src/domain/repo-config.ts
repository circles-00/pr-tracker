import type { ProviderClient } from '../api/provider';
import { storage } from '../platform/storage';
import { projectKey, type ProjectId } from '../shared/providers';
import type { RepoConfig } from '../shared/types';
import { detectRepoTargets } from './target-branches';

async function save(config: RepoConfig, key: string): Promise<void> {
  await storage.update('repos', (all) => {
    all[key] = config;
  });
}

/** Detects which branches this repo's MRs / PRs usually target and stores them on the config. */
export async function refreshRepoTargets(client: ProviderClient, config: RepoConfig): Promise<RepoConfig> {
  const stats = await detectRepoTargets(client, config.projectId);
  const next: RepoConfig = {
    ...config,
    targetBranches: stats.suggested,
    targetStats: { ...stats, detectedAt: new Date().toISOString() },
  };

  await save(next, projectKey(client.provider, config.projectId));
  return next;
}

export async function getOrDetectRepoConfig(
  client: ProviderClient,
  projectId: ProjectId,
  path: string,
): Promise<RepoConfig> {
  const key = projectKey(client.provider, projectId);
  const stored = (await storage.get('repos'))[key];

  if (stored) {
    if (stored.targetBranches !== undefined) return stored;

    // Configs from before per-repo targets: detect once, but never block tracking on it.
    return refreshRepoTargets(client, stored).catch((err: unknown) => {
      console.warn(`[pr-tracker] could not detect target branches for ${path}`, err);
      return stored;
    });
  }

  const project = await client.project(projectId);
  const [hasMaster, hasMain] = await Promise.all([
    client.branchExists(projectId, 'master'),
    client.branchExists(projectId, 'main'),
  ]);

  const config: RepoConfig = {
    provider: client.provider,
    projectId,
    path,
    deployBranch: hasMaster ? 'master' : hasMain ? 'main' : project.defaultBranch,
    // Promotion (e.g. develop → master) is opt-in per repo in Settings → Repositories.
    promotion: null,
  };

  try {
    return await refreshRepoTargets(client, config);
  } catch (err) {
    console.warn(`[pr-tracker] could not detect target branches for ${path}`, err);
    await save(config, key);
    return config;
  }
}

export function repoAllowsTarget(config: RepoConfig, targetBranch: string): boolean {
  return !config.targetBranches?.length || config.targetBranches.includes(targetBranch);
}
