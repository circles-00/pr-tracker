import { extension } from '../platform/extension';
import { storage } from '../platform/storage';
import { LEGACY_SELF_HOSTED_SCRIPT_ID, PROVIDER_SCRIPT_PREFIX } from '../shared/constants';
import { originOf, PROVIDERS } from '../shared/providers';

/** gitlab.com is covered by the manifest; every other host is registered once the user grants it. */
const STATIC_ORIGINS: ReadonlySet<string> = new Set(['https://gitlab.com']);

export async function syncProviderContentScripts(): Promise<void> {
  const { providers } = await storage.get('settings');
  await extension.unregisterContentScript(LEGACY_SELF_HOSTED_SCRIPT_ID).catch(() => undefined);

  for (const provider of PROVIDERS) {
    const origin = originOf(providers[provider].baseUrl);
    const target = origin && !STATIC_ORIGINS.has(origin) ? origin : null;

    try {
      await extension.syncContentScript(`${PROVIDER_SCRIPT_PREFIX}${provider}`, target, ['content.js']);
    } catch (err) {
      console.warn(`[pr-tracker] could not register the ${provider} content script`, err);
    }
  }
}
