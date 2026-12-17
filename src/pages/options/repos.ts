import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { timeAgo } from '../../shared/format';
import { PROVIDER_META, projectKey, providerOf } from '../../shared/providers';
import type { RepoConfig } from '../../shared/types';
import { h } from '../shared/dom';
import { providerLogo } from '../shared/logos';
import { flashSaved } from './flash';

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const keyOf = (cfg: RepoConfig): string => projectKey(providerOf(cfg), cfg.projectId);

function detectionNote(cfg: RepoConfig): string {
  const stats = cfg.targetStats;
  if (cfg.targetBranches === undefined) return 'Not detected yet. Any branch is tracked until then.';
  if (!stats) return cfg.targetBranches.length ? 'Set by hand.' : 'Any branch is tracked.';
  if (!stats.sample) return `No MRs / PRs to learn from (checked ${timeAgo(stats.detectedAt)}). Any branch is tracked.`;

  const breakdown = stats.ranked
    .slice(0, 4)
    .map((r) => `${r.branch} ×${r.count}`)
    .join(' · ');
  return `Last ${stats.sample} MRs / PRs: ${breakdown} · detected ${timeAgo(stats.detectedAt)}`;
}

async function redetect(cfg: RepoConfig, button: HTMLButtonElement, note: HTMLElement): Promise<void> {
  button.disabled = true;
  button.classList.add('spinning-label');
  note.textContent = 'Reading recent MRs / PRs…';

  try {
    await bus.send('refreshRepoTargets', { key: keyOf(cfg) });
  } catch (err) {
    note.textContent = err instanceof Error ? err.message : String(err);
    note.classList.add('error-text');
  } finally {
    button.disabled = false;
    button.classList.remove('spinning-label');
  }
}

function repoItem(cfg: RepoConfig): HTMLElement {
  const provider = providerOf(cfg);

  const targetsInput = h('input', {
    type: 'text',
    value: (cfg.targetBranches ?? []).join(', '),
    placeholder: 'any branch',
    spellcheck: 'false',
  });
  const fromInput = h('input', { type: 'text', value: cfg.promotion?.from ?? '', placeholder: 'off', spellcheck: 'false' });
  const toInput = h('input', { type: 'text', value: cfg.promotion?.to ?? cfg.deployBranch, spellcheck: 'false' });
  const note = h('div', { class: 'small muted' }, detectionNote(cfg));
  const actions = h('div', { class: 'row repo-actions' });

  const detectBtn = h(
    'button',
    {
      type: 'button',
      class: 'small',
      title: 'Detect from this repo’s recent MRs / PRs',
      onclick: () => void redetect(cfg, detectBtn, note),
    },
    '↻ Detect',
  );

  const save = async () => {
    const targets = splitList(targetsInput.value);
    const from = fromInput.value.trim();
    const to = toInput.value.trim() || cfg.deployBranch;
    const editedTargets = targets.join(',') !== (cfg.targetBranches ?? []).join(',');

    await bus.send('saveRepo', {
      repo: {
        ...cfg,
        deployBranch: to,
        promotion: from ? { from, to } : null,
        targetBranches: targets,
        // A hand edit replaces the suggestion, so its stats would no longer explain the list.
        targetStats: editedTargets ? undefined : cfg.targetStats,
      },
    });
    flashSaved(actions);
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter') void save();
  };
  for (const input of [targetsInput, fromInput, toInput]) input.addEventListener('keydown', onEnter);

  actions.append(
    h('button', { type: 'button', class: 'primary small', onclick: () => void save() }, 'Save'),
    h(
      'button',
      {
        type: 'button',
        class: 'ghost',
        title: 'Forget this repo; it is re-detected next time one of its MRs / PRs shows up',
        onclick: () => void bus.send('deleteRepo', { key: keyOf(cfg) }),
      },
      '✕',
    ),
  );

  return h(
    'div',
    { class: 'repo-item' },
    h(
      'div',
      { class: 'row' },
      providerLogo(provider),
      h('strong', { class: 'grow truncate', title: `${PROVIDER_META[provider].name} · ${cfg.path}` }, cfg.path),
      actions,
    ),
    h(
      'div',
      { class: 'repo-fields' },
      h(
        'div',
        { class: 'stack-tight' },
        h('label', { class: 'small muted' }, 'Target branches'),
        h('div', { class: 'row' }, targetsInput, detectBtn),
        note,
      ),
      h(
        'div',
        { class: 'stack-tight' },
        h('label', { class: 'small muted' }, 'Promotion'),
        h('div', { class: 'row' }, fromInput, h('span', { class: 'muted' }, '→'), toInput),
        h('div', { class: 'small muted' }, cfg.promotion ? `${cfg.promotion.from} → ${cfg.promotion.to} MRs / PRs are followed.` : 'Off. Set a source branch (e.g. develop) to turn it on.'),
      ),
    ),
  );
}

export async function renderRepos(container: HTMLElement): Promise<void> {
  const repos = Object.values(await storage.get('repos')).sort((a, b) => a.path.localeCompare(b.path));
  const status = h('span', { class: 'small muted' });

  const refreshAll = h(
    'button',
    {
      type: 'button',
      disabled: !repos.length,
      onclick: async () => {
        refreshAll.disabled = true;
        let failed = 0;

        for (const [i, cfg] of repos.entries()) {
          status.textContent = `Detecting ${i + 1} of ${repos.length}…`;
          await bus.send('refreshRepoTargets', { key: keyOf(cfg) }).catch(() => failed++);
        }

        status.textContent = failed ? `Done, ${failed} could not be read.` : 'All repositories re-detected.';
        refreshAll.disabled = false;
      },
    },
    '↻ Refresh all',
  );

  container.replaceChildren(
    h('div', { class: 'row' }, h('h2', { class: 'grow section-heading' }, 'Repositories'), status, refreshAll),
    h(
      'div',
      { class: 'small muted' },
      'Each repository tracks MRs / PRs into its own target branches, detected from where its recent MRs / PRs go. Edit them, or press ↻ to detect again.',
    ),
    repos.length
      ? h('div', { class: 'stack' }, repos.map(repoItem))
      : h('div', { class: 'card muted small' }, 'Repositories show up here once one of their MRs / PRs is watched.'),
  );
}
