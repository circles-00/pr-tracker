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
  const [hasDevelop, hasMaster, hasMain] = await Promise.all([
    client.branchExists(projectId, 'develop'),
    client.branchExists(projectId, 'master'),
    client.branchExists(projectId, 'main'),
  ]);

  const deployBranch = hasMaster ? 'master' : hasMain ? 'main' : project.defaultBranch;
  const config: RepoConfig = {
    provider: client.provider,
    projectId,
    path,
    deployBranch,
    promotion: hasDevelop && deployBranch !== 'develop' ? { from: 'develop', to: deployBranch } : null,
  };

  await storage.update('repos', (all) => {
    all[key] = config;
  });

  return config;
}
