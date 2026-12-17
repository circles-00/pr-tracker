import { PROVIDERS, type ProviderId } from '../shared/providers';
import type { Account, Accounts, Auth, Me } from '../shared/types';
import { storage } from './storage';

const LEGACY_KEYS = ['auth', 'me', 'authError'] as const;

/**
 * Moves the single-account keys used before multi-provider support (`auth`, `me`, `authError`)
 * into `accounts.gitlab`. Safe to call repeatedly.
 */
export async function migrateLegacyStorage(): Promise<void> {
  const raw = (await chrome.storage.local.get([...LEGACY_KEYS, 'accounts'])) as Record<string, unknown>;
  if (LEGACY_KEYS.every((k) => raw[k] === undefined)) return;

  const accounts = (raw.accounts ?? {}) as Accounts;
  if (raw.auth && !accounts.gitlab) {
    accounts.gitlab = {
      auth: raw.auth as Auth,
      me: (raw.me as Me | null) ?? null,
      error: (raw.authError as string | null) ?? null,
      connectedAt: new Date().toISOString(),
    };
  }

  await chrome.storage.local.set({ accounts });
  for (const key of LEGACY_KEYS) await chrome.storage.local.remove(key);
}

export function connectedProviders(accounts: Accounts): ProviderId[] {
  return PROVIDERS.filter((p) => accounts[p]);
}

export async function getAccount(provider: ProviderId): Promise<Account | null> {
  return (await storage.get('accounts'))[provider] ?? null;
}

export async function patchAccount(provider: ProviderId, patch: Partial<Account>): Promise<void> {
  await storage.update('accounts', (all) => {
    const current = all[provider];
    if (current) all[provider] = { ...current, ...patch };
  });
}

export async function setAccountError(provider: ProviderId, error: string | null): Promise<void> {
  const account = await getAccount(provider);
  if (!account || account.error === error) return;
  await patchAccount(provider, { error });
}
