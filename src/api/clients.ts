import type { ProviderId } from '../shared/providers';
import { GitHubClient } from './github';
import { GitLabClient } from './gitlab';
import type { ProviderClient } from './provider';

export function createClient(provider: ProviderId): Promise<ProviderClient> {
  return provider === 'github' ? GitHubClient.create() : GitLabClient.create();
}
