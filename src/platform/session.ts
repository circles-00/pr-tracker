import type { ProviderId } from '../shared/providers';

export interface PendingNotification {
  url: string;
  promoteKey?: string;
}

const EXPECT_TOKEN_KEY = 'expectTokenUntil';
const PENDING_PREFIX = 'notif:';

export class SessionStore {
  async setPendingNotification(id: string, pending: PendingNotification): Promise<void> {
    await chrome.storage.session.set({ [`${PENDING_PREFIX}${id}`]: pending });
  }

  async getPendingNotification(id: string): Promise<PendingNotification | undefined> {
    const key = `${PENDING_PREFIX}${id}`;
    const res = await chrome.storage.session.get(key);
    return res[key] as PendingNotification | undefined;
  }

  async clearPendingNotification(id: string): Promise<void> {
    await chrome.storage.session.remove(`${PENDING_PREFIX}${id}`);
  }

  async setExpectTokenUntil(provider: ProviderId, timestampMs: number): Promise<void> {
    await chrome.storage.session.set({ [`${EXPECT_TOKEN_KEY}:${provider}`]: timestampMs });
  }

  async getExpectTokenUntil(provider: ProviderId): Promise<number | null> {
    const key = `${EXPECT_TOKEN_KEY}:${provider}`;
    const res = await chrome.storage.session.get(key);
    return typeof res[key] === 'number' ? res[key] : null;
  }

  async clearExpectToken(provider: ProviderId): Promise<void> {
    await chrome.storage.session.remove(`${EXPECT_TOKEN_KEY}:${provider}`);
  }
}

export const session = new SessionStore();
