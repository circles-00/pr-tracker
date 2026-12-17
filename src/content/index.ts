import { extension } from '../platform/extension';
import { storage } from '../platform/storage';
import { PROVIDER_META, type ProviderId } from '../shared/providers';
import { providerForOrigin } from '../shared/target';
import type { Settings } from '../shared/types';
import { SidebarLayoutTracker } from './sidebar-layout';
import { ToastStackController } from './toast-stack';
import { TokenHandoffController } from './token-handoff';
import { WatchButtonController } from './watch-button';

interface NavigationApi {
  addEventListener(type: 'navigatesuccess', listener: () => void): void;
  removeEventListener(type: 'navigatesuccess', listener: () => void): void;
}

function getNavigationApi(): NavigationApi | null {
  const nav = (window as unknown as { navigation?: NavigationApi }).navigation;
  return nav && typeof nav.addEventListener === 'function' ? nav : null;
}

const LOADED_FLAG = '__prTrackerContentLoaded';

function init(provider: ProviderId, providers: Settings['providers']): void {
  // Pages pick up the provider's colour through a custom property inherited by every shadow root.
  document.documentElement.style.setProperty('--pt-accent', PROVIDER_META[provider].accent);

  const layout = new SidebarLayoutTracker();
  const watchButton = new WatchButtonController(layout, provider, providers);
  const tokenHandoff = new TokenHandoffController(provider);
  const toastStack = new ToastStackController(layout);
  const nav = getNavigationApi();

  let lastPath = '';

  const teardown = (): void => {
    unsubscribeStorage();
    if (nav) nav.removeEventListener('navigatesuccess', handleRouteChange);
    window.removeEventListener('popstate', handleRouteChange);
    document.removeEventListener('turbo:load', handleRouteChange);
    watchButton.destroy();
    tokenHandoff.destroy();
    toastStack.destroy();
    layout.stop();
  };

  const handleRouteChange = (): void => {
    if (!extension.isContextValid()) {
      teardown();
      return;
    }

    if (location.pathname === lastPath) return;

    lastPath = location.pathname;
    watchButton.onRouteChange();
    tokenHandoff.onRouteChange();
  };

  const unsubscribeStorage = storage.onChanged((changes) => {
    if (!extension.isContextValid()) {
      teardown();
      return;
    }

    watchButton.onStorageChanged(changes);
    void toastStack.onStorageChanged(changes);
  });

  if (nav) nav.addEventListener('navigatesuccess', handleRouteChange);
  window.addEventListener('popstate', handleRouteChange);
  // GitHub navigates with Turbo; this fires after each soft navigation.
  document.addEventListener('turbo:load', handleRouteChange);

  handleRouteChange();
}

async function boot(): Promise<void> {
  const flags = window as unknown as Record<string, boolean>;
  if (flags[LOADED_FLAG]) return;
  flags[LOADED_FLAG] = true;

  const { providers } = await storage.get('settings');
  const provider = providerForOrigin(location.origin, providers);
  if (provider) init(provider, providers);
}

void boot();
