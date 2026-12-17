import type { ProviderClient } from '../api/provider';
import { storage } from '../platform/storage';
import { projectKey, type ProjectId } from '../shared/providers';
import type { RepoConfig } from '../shared/types';

export async function getOrDetectRepoConfig(
  client: ProviderClient,
  projectId: ProjectId,
  path: string,
): Promise<RepoConfig> {
  const key = projectKey(client.provider, projectId);
  const repos = await storage.get('repos');
  if (repos[key]) return repos[key];

  const project = await client.project(projectId);
  const [hasMaster, hasMain] = await Promise.all([
    client.branchExists(projectId, 'master'),
    client.branchExists(projectId, 'main'),
  ]);

  const deployBranch = hasMaster ? 'master' : hasMain ? 'main' : project.defaultBranch;
  const config: RepoConfig = {
    provider: client.provider,
    projectId,
    path,
    deployBranch,
    // Promotion (e.g. develop → master) is opt-in per repo in Settings → Repositories.
    promotion: null,
  };

  await storage.update('repos', (all) => {
    all[key] = config;
  });

  return config;
}
