import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { PROVIDER_META, PROVIDERS, type ProviderId } from '../../shared/providers';
import { createDefaultRule, ruleAppliesTo } from '../../shared/rules';
import type { Accounts, AutoPromote, NotifyPrefs, Rule } from '../../shared/types';
import { h } from '../shared/dom';
import { providerLogo } from '../shared/logos';
import { flashSaved } from './flash';

const NOTIFY_LABELS: [keyof NotifyPrefs, string][] = [
  ['merged', 'Merged into promotion branch'],
  ['promotion', 'Promotion MR / PR opened, auto-merge on'],
  ['masterMerged', 'Merged into deploy branch'],
  ['staging', '✅ Deployed'],
  ['failures', '❌ Failures / blocked'],
];

const PROMOTE_LABELS: Record<AutoPromote, string> = {
  off: 'Off: just watch',
  ask: 'Ask: notification with “Promote now”',
  on: 'On: open promotion MR / PR and set auto-merge',
};

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Last detection result per rule, shown under its target branches until the page reloads. */
const detectHints = new Map<string, string>();

function providerChips(rule: Rule, accounts: Accounts): { el: HTMLElement; read: () => ProviderId[] | null } {
  const inputs = new Map<ProviderId, HTMLInputElement>();

  const chips = PROVIDERS.map((p) => {
    const input = h('input', { type: 'checkbox', checked: ruleAppliesTo(rule, p) });
    inputs.set(p, input);

    return h(
      'label',
      {
        class: `chip${accounts[p] ? '' : ' chip-off'}`,
        title: accounts[p] ? '' : `${PROVIDER_META[p].name} is not connected yet; the rule starts applying once it is.`,
      },
      input,
      providerLogo(p),
      PROVIDER_META[p].name,
    );
  });

  return {
    el: h('div', { class: 'chips' }, chips),
    read: () => {
      const picked = PROVIDERS.filter((p) => inputs.get(p)!.checked);
      if (!picked.length) return null;
      // Every provider ticked is stored as "all", so providers added later are included too.
      return picked.length === PROVIDERS.length ? [] : picked;
    },
  };
}

function ruleCard(rule: Rule, accounts: Accounts): HTMLElement {
  const nameInput = h('input', { type: 'text', value: rule.name });
  const authorsInput = h('input', { type: 'text', value: rule.authors.join(', '), placeholder: 'me, someone' });
  const reposInput = h('input', { type: 'text', value: rule.repos.join(', '), placeholder: '*  or  my-group/*, owner/repo' });
  const providers = providerChips(rule, accounts);
  const targetsInput = h('input', { type: 'text', value: rule.targetBranches.join(', '), placeholder: 'any branch' });
  const targetsHint = h('div', { class: 'small muted detect-hint' }, detectHints.get(rule.id) ?? '');
  const detectBtn = h(
    'button',
    {
      type: 'button',
      class: 'small',
      title: 'Re-detect from your recent MRs / PRs and apply',
      onclick: async () => {
        detectBtn.disabled = true;
        detectBtn.textContent = '↻ Detecting…';
        targetsHint.textContent = 'Looking at your recent MRs / PRs…';

        try {
          const stats = await bus.send('detectTargetBranches', { providers: rule.providers ?? [] });
          if (!stats.sample) {
            targetsHint.textContent = 'No recent MRs / PRs found, so nothing changed.';
            return;
          }

          const breakdown = stats.ranked.slice(0, 5).map((r) => `${r.branch} ×${r.count}`).join(' · ');
          // Kept outside the card: saving re-renders the rules list.
          detectHints.set(rule.id, `Detected from your last ${stats.sample} MRs / PRs: ${breakdown}`);
          await bus.send('saveRule', { rule: { ...rule, targetBranches: stats.suggested } });
        } catch (err) {
          targetsHint.textContent = err instanceof Error ? err.message : String(err);
        } finally {
          detectBtn.disabled = false;
          detectBtn.textContent = '↻ Refresh';
        }
      },
    },
    '↻ Refresh',
  );
  const enabledInput = h('input', { type: 'checkbox', checked: rule.enabled });

  const promoteSelect = h(
    'select',
    {},
    (Object.keys(PROMOTE_LABELS) as AutoPromote[]).map((v) =>
      h('option', { value: v, selected: rule.autoPromote === v }, PROMOTE_LABELS[v]),
    ),
  );

  const notifyInputs: Record<keyof NotifyPrefs, HTMLInputElement> = {
    merged: h('input', { type: 'checkbox', checked: rule.notify.merged }),
    promotion: h('input', { type: 'checkbox', checked: rule.notify.promotion }),
    masterMerged: h('input', { type: 'checkbox', checked: rule.notify.masterMerged }),
    staging: h('input', { type: 'checkbox', checked: rule.notify.staging }),
    failures: h('input', { type: 'checkbox', checked: rule.notify.failures }),
  };

  const actionsEl = h('div', { class: 'row' });

  const save = async () => {
    const picked = providers.read();
    if (!picked) {
      flashSaved(actionsEl, 'Pick at least one provider');
      return;
    }

    const updated: Rule = {
      ...rule,
      providers: picked.length ? picked : undefined,
      name: nameInput.value.trim() || 'Rule',
      enabled: enabledInput.checked,
      authors: splitList(authorsInput.value),
      repos: splitList(reposInput.value),
      targetBranches: splitList(targetsInput.value),
      autoPromote: promoteSelect.value as AutoPromote,
      notify: {
        merged: notifyInputs.merged.checked,
        promotion: notifyInputs.promotion.checked,
        masterMerged: notifyInputs.masterMerged.checked,
        staging: notifyInputs.staging.checked,
        failures: notifyInputs.failures.checked,
      },
    };

    await bus.send('saveRule', { rule: updated });
    flashSaved(actionsEl);
  };

  actionsEl.append(
    h('button', { type: 'button', class: 'primary', onclick: () => void save() }, 'Save'),
    h('button', { type: 'button', class: 'danger', onclick: () => void bus.send('deleteRule', { id: rule.id }) }, 'Delete'),
  );

  return h(
    'div',
    { class: 'card stack' },
    h('div', { class: 'row' }, h('label', { class: 'check' }, enabledInput, 'Enabled'), nameInput),
    h('div', { class: 'field' }, h('label', {}, 'Providers'), providers.el),
    h('div', { class: 'field' }, h('label', {}, 'Authors'), authorsInput),
    h('div', { class: 'field' }, h('label', {}, 'Repos (globs)'), reposInput),
    h(
      'div',
      { class: 'field' },
      h('label', {}, 'Target branches'),
      h('div', { class: 'stack-tight' }, h('div', { class: 'row' }, targetsInput, detectBtn), targetsHint),
    ),
    h('div', { class: 'field' }, h('label', {}, 'Auto-promote'), promoteSelect),
    h(
      'div',
      { class: 'field' },
      h('label', {}, 'Notify on'),
      h('div', {}, NOTIFY_LABELS.map(([k, label]) => h('label', { class: 'check' }, notifyInputs[k], label))),
    ),
    h(
      'div',
      { class: 'small muted' },
      `Watches open MRs / PRs from the last 7 days and any created after ${new Date(rule.createdAt).toLocaleString()}.`,
    ),
    actionsEl,
  );
}

export async function renderRules(container: HTMLElement): Promise<void> {
  const { rules, accounts } = await storage.getMany(['rules', 'accounts']);

  container.replaceChildren(
    h(
      'div',
      { class: 'row' },
      h('h2', { class: 'grow section-heading' }, 'Rules'),
      h(
        'button',
        {
          type: 'button',
          onclick: async () => {
            // New rules start from the branches you usually merge into; empty if that can't be read.
            const stats = await bus.send('detectTargetBranches', {}).catch(() => null);
            await bus.send('saveRule', { rule: createDefaultRule('New rule', stats?.suggested ?? []) });
          },
        },
        '+ Add rule',
      ),
    ),
    h(
      'div',
      { class: 'small muted' },
      'MRs and PRs matching any enabled rule are watched automatically. “me” means your account on each provider.',
    ),
    ...(rules.length
      ? rules.map((rule) => ruleCard(rule, accounts))
      : [h('div', { class: 'muted' }, 'No rules. You can still watch MRs and PRs from the 🔔 button on GitLab or GitHub.')]),
  );
}
