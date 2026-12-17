import { migrateLegacyStorage } from '../platform/accounts';
import { extension } from '../platform/extension';
import { bus } from '../platform/messaging';
import { notifications } from '../platform/notifications';
import { hydrateSettings, storage } from '../platform/storage';
import { POLL_ALARM_NAME } from '../shared/constants';
import { refreshBadge } from './badge';
import { syncProviderContentScripts } from './content-scripts';
import { createMessageHandlers, runLockedTick } from './handlers';
import { stateLock } from './lock';

async function schedulePollAlarm(): Promise<void> {
  const { pollMinutes } = await storage.get('settings');
  await extension.scheduleAlarm(POLL_ALARM_NAME, pollMinutes);
}

const handlers = createMessageHandlers();
bus.register(handlers);

void stateLock.run(migrateLegacyStorage).then(refreshBadge);

extension.onAlarm(POLL_ALARM_NAME, () => {
  void runLockedTick();
});

notifications.onClicked(async (id, pending) => {
  if (pending) await extension.openTab(pending.url);
  await handlers.readFeed({ ids: [id] }, {});
});

notifications.onButtonClicked(async (id, buttonIndex, pending) => {
  if (buttonIndex === 0 && pending.promoteKey) {
    await handlers.promote({ key: pending.promoteKey }, {});
  } else {
    await extension.openTab(pending.url);
  }

  await handlers.readFeed({ ids: [id] }, {});
});

notifications.onClosed(() => undefined);

storage.onChanged((changes) => {
  if (changes.settings) {
    const before = hydrateSettings(changes.settings.oldValue);
    const after = hydrateSettings(changes.settings.newValue);

    if (before.pollMinutes !== after.pollMinutes) void schedulePollAlarm();
    if (JSON.stringify(before.providers) !== JSON.stringify(after.providers)) void syncProviderContentScripts();
  }

  if (changes.watches || changes.pipelineWatches || changes.feed || changes.accounts || changes.settings) {
    void refreshBadge();
  }
});

extension.onInstalled((reason) => {
  void schedulePollAlarm();
  void refreshBadge();
  void syncProviderContentScripts();

  if (reason === 'install') extension.openOptions();
});

extension.onPermissionsAdded(() => {
  void syncProviderContentScripts();
});

extension.onStartup(() => {
  void schedulePollAlarm();
  void runLockedTick();
});

extension.onUpdateAvailable(() => {
  extension.reload();
});
