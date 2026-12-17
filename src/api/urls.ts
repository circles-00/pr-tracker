import { extension } from '../platform/extension';
import type { ProviderId } from '../shared/providers';

export function oauthAppsUrl(provider: ProviderId, baseUrl: string): string {
  return provider === 'github'
    ? new URL('/settings/applications/new', baseUrl).toString()
    : new URL('/-/user_settings/applications', baseUrl).toString();
}

export function newTokenUrl(provider: ProviderId, baseUrl: string): string {
  if (provider === 'github') {
    const url = new URL('/settings/tokens/new', baseUrl);
    url.searchParams.set('description', 'PR Tracker');
    url.searchParams.set('scopes', 'repo,read:user');
    return url.toString();
  }

  const url = new URL('/-/user_settings/personal_access_tokens', baseUrl);
  url.searchParams.set('name', 'PR Tracker');
  url.searchParams.set('scopes', 'api');
  url.searchParams.set('description', 'Used by the PR Tracker Chrome extension');
  return url.toString();
}

export function redirectUri(): string {
  return extension.getRedirectUrl();
}
