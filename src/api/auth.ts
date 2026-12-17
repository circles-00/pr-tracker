import { getAccount, patchAccount } from '../platform/accounts';
import { extension } from '../platform/extension';
import { storage } from '../platform/storage';
import { PROVIDER_META, type ProviderId } from '../shared/providers';
import type { Auth } from '../shared/types';
import { redirectUri } from './urls';

const GITLAB_SCOPE = 'api';
const GITHUB_SCOPE = 'repo read:user';

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface AuthHeaderResult {
  headers: Record<string, string>;
  canRefresh: boolean;
}

export interface DeviceFlowStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePollResult = 'pending' | 'slow_down' | 'done';

function base64url(bytes: Uint8Array): string {
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(len = 48): string {
  return base64url(crypto.getRandomValues(new Uint8Array(len)));
}

async function sha256(input: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
}

function toOAuth(token: TokenResponse): Auth {
  return {
    kind: 'oauth',
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: token.refresh_token ? Date.now() + (token.expires_in ?? 7200) * 1000 : undefined,
  };
}

const DEVICE_ERRORS: Record<string, string> = {
  expired_token: 'The code expired. Start again.',
  access_denied: 'Authorization was denied on GitHub.',
  incorrect_client_credentials: 'GitHub does not recognize that Client ID.',
  device_flow_disabled: 'Device Flow is off for this OAuth app. Tick “Enable Device Flow” in its settings.',
  unsupported_grant_type: 'GitHub rejected the sign-in request.',
};

export class AuthService {
  private readonly refreshing = new Map<ProviderId, Promise<Auth | null>>();

  private async save(provider: ProviderId, auth: Auth): Promise<void> {
    await storage.update('accounts', (all) => {
      all[provider] = { auth, me: null, error: null, connectedAt: new Date().toISOString() };
    });
  }

  async signInWithGitLabOAuth(): Promise<void> {
    const { gitlab } = (await storage.get('settings')).providers;
    const clientId = gitlab.oauthClientId.trim();
    if (!clientId) throw new Error('Paste the Application ID from your GitLab OAuth application first.');

    const verifier = randomString(64);
    const challenge = base64url(await sha256(verifier));
    const state = randomString(16);

    const url = new URL(`${gitlab.baseUrl}/oauth/authorize`);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri());
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', GITLAB_SCOPE);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');

    const responseUrl = await extension.launchWebAuthFlow(url.toString());
    if (!responseUrl) throw new Error('Sign-in was cancelled.');

    const params = new URL(responseUrl).searchParams;
    const oauthError = params.get('error');
    if (oauthError) throw new Error(params.get('error_description') ?? oauthError);
    if (params.get('state') !== state) throw new Error('OAuth state mismatch.');

    const code = params.get('code');
    if (!code) throw new Error('No authorization code returned.');

    const token = await this.gitlabTokenRequest(gitlab.baseUrl, {
      client_id: clientId,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri(),
      code_verifier: verifier,
    });

    await this.save('gitlab', toOAuth(token));
  }

  async startGitHubDeviceFlow(): Promise<DeviceFlowStart> {
    const { github } = (await storage.get('settings')).providers;
    const clientId = github.oauthClientId.trim();
    if (!clientId) throw new Error('Paste the Client ID from your GitHub OAuth app first.');

    const res = await this.githubForm(`${github.baseUrl}/login/device/code`, { client_id: clientId, scope: GITHUB_SCOPE });
    if (typeof res.error === 'string') throw new Error(DEVICE_ERRORS[res.error] ?? String(res.error_description ?? res.error));

    return {
      deviceCode: String(res.device_code),
      userCode: String(res.user_code),
      verificationUri: String(res.verification_uri),
      expiresIn: Number(res.expires_in) || 900,
      interval: Number(res.interval) || 5,
    };
  }

  async pollGitHubDeviceFlow(deviceCode: string): Promise<DevicePollResult> {
    const { github } = (await storage.get('settings')).providers;
    const res = await this.githubForm(`${github.baseUrl}/login/oauth/access_token`, {
      client_id: github.oauthClientId.trim(),
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });

    if (res.error === 'authorization_pending') return 'pending';
    if (res.error === 'slow_down') return 'slow_down';
    if (typeof res.error === 'string') throw new Error(DEVICE_ERRORS[res.error] ?? String(res.error_description ?? res.error));

    await this.save('github', toOAuth(res as unknown as TokenResponse));
    return 'done';
  }

  async signInWithToken(provider: ProviderId, token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) throw new Error('Personal access token cannot be empty.');

    await this.save(provider, { kind: 'pat', token: trimmed });
  }

  async signOut(provider: ProviderId): Promise<void> {
    await storage.update('accounts', (all) => {
      delete all[provider];
    });
    await storage.update('lastDiscovery', (all) => {
      delete all[provider];
    });
  }

  async getHeaders(provider: ProviderId, forceRefresh = false): Promise<AuthHeaderResult | null> {
    let current = (await getAccount(provider))?.auth;
    if (!current) return null;

    const token = current.kind === 'pat' ? current.token : current.accessToken;
    if (provider === 'github') {
      return { headers: { Authorization: `Bearer ${token}` }, canRefresh: false };
    }

    if (current.kind === 'pat') {
      return { headers: { 'PRIVATE-TOKEN': current.token }, canRefresh: false };
    }

    const refreshable = Boolean(current.refreshToken && current.expiresAt);
    if (refreshable && (forceRefresh || current.expiresAt! - Date.now() < 60_000)) {
      let pending = this.refreshing.get(provider);
      if (!pending) {
        pending = this.refreshGitLab(current).finally(() => this.refreshing.delete(provider));
        this.refreshing.set(provider, pending);
      }

      current = (await pending) ?? undefined;
      if (!current || current.kind !== 'oauth') return null;
    }

    return { headers: { Authorization: `Bearer ${current.accessToken}` }, canRefresh: refreshable };
  }

  private async githubForm(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });

    const text = await res.text();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`GitHub sign-in failed (${res.status}). Check the server URL and Client ID.`);
    }
  }

  private async gitlabTokenRequest(baseUrl: string, body: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });

    if (!res.ok) {
      throw new Error(`Token request failed (${res.status}): ${await res.text()}`);
    }

    return (await res.json()) as TokenResponse;
  }

  private async refreshGitLab(current: Extract<Auth, { kind: 'oauth' }>): Promise<Auth | null> {
    const { gitlab } = (await storage.get('settings')).providers;

    try {
      const token = await this.gitlabTokenRequest(gitlab.baseUrl, {
        client_id: gitlab.oauthClientId.trim(),
        refresh_token: current.refreshToken ?? '',
        grant_type: 'refresh_token',
        redirect_uri: redirectUri(),
      });
      const next = toOAuth(token);
      await patchAccount('gitlab', { auth: next });
      return next;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await patchAccount('gitlab', { error: `${PROVIDER_META.gitlab.name} session expired, sign in again. (${message})` });
      return null;
    }
  }
}

export const auth = new AuthService();
