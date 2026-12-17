import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { describeTarget, parseTarget, type Target } from '../../shared/target';
import { h } from '../shared/dom';
import { providerLogo } from '../shared/logos';

export function addWatchForm(
  tabTarget: Target | null,
  tabState: 'unwatched' | 'active' | 'history',
  onAdded: (message: string) => void,
): HTMLElement {
  const input = h('input', { type: 'text', placeholder: 'Paste an MR, PR, pipeline or Actions run URL' });
  const errEl = h('div', { class: 'small error-text' });

  const add = async (target: Target) => {
    errEl.textContent = '';

    try {
      const result = await bus.send('watch', { target });
      input.value = '';
      onAdded(result.message);
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
    }
  };

  const tabName = tabTarget ? describeTarget(tabTarget) : '';

  return h(
    'div',
    { class: 'stack' },
    tabTarget &&
      tabState === 'unwatched' &&
      h(
        'button',
        { type: 'button', class: 'primary watch-tab', onclick: () => void add(tabTarget) },
        providerLogo(tabTarget.provider),
        `Watch ${tabName}`,
      ),
    tabTarget &&
      tabState === 'history' &&
      h('button', { type: 'button', disabled: true }, `✓ Already watched ${tabName}`),
    h(
      'form',
      {
        class: 'row',
        onsubmit: async (event) => {
          event.preventDefault();

          const { providers } = await storage.get('settings');
          const parsed = parseTarget(input.value.trim(), providers);
          if (!parsed) {
            errEl.textContent = 'That doesn’t look like a merge request, pull request, pipeline or Actions run URL.';
            return;
          }

          void add(parsed);
        },
      },
      input,
      h('button', { type: 'submit', class: 'primary' }, 'Add'),
    ),
    errEl,
  );
}
