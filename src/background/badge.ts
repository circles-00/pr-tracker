import { connectedProviders } from '../platform/accounts';
import { extension } from '../platform/extension';
import { storage } from '../platform/storage';

export async function refreshBadge(): Promise<void> {
  const { watches, pipelineWatches, feed, accounts, settings } = await storage.getMany([
    'watches',
    'pipelineWatches',
    'feed',
    'accounts',
    'settings',
  ]);

  const connected = connectedProviders(accounts);
  const activeCount = Object.keys(watches).length + Object.keys(pipelineWatches).length;
  const unreadCount = feed.filter((item) => !item.read).length;

  if (!connected.length || connected.some((p) => accounts[p]?.error)) {
    await extension.setBadge('!', '#d93025');
    return;
  }

  if (unreadCount > 0 && !settings.paused) {
    await extension.setBadge(String(unreadCount), '#d93025');
    return;
  }

  const text = settings.paused ? '‖' : activeCount ? String(activeCount) : '';
  const color = settings.paused ? '#80868b' : '#fc6d26';
  await extension.setBadge(text, color);
}
