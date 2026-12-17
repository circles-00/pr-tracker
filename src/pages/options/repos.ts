import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { PROVIDER_META, projectKey, providerOf } from '../../shared/providers';
import type { RepoConfig } from '../../shared/types';
import { h } from '../shared/dom';
import { providerLogo } from '../shared/logos';
import { flashSaved } from './flash';

function repoRow(cfg: RepoConfig): HTMLElement {
  const deployInput = h('input', { type: 'text', value: cfg.deployBranch });
  const fromInput = h('input', { type: 'text', value: cfg.promotion?.from ?? '', placeholder: 'none' });
  const cell = h('td', { class: 'actions-cell' });

  const save = async () => {
    const deployBranch = deployInput.value.trim() || cfg.deployBranch;
    const fromBranch = fromInput.value.trim();

    await bus.send('saveRepo', {
      repo: {
        ...cfg,
        deployBranch,
        promotion: fromBranch ? { from: fromBranch, to: deployBranch } : null,
      },
    });
    flashSaved(cell);
  };

  cell.append(
    h('button', { type: 'button', class: 'primary small', onclick: () => void save() }, 'Save'),
    ' ',
    h(
      'button',
      {
        type: 'button',
        class: 'ghost',
        title: 'Forget and re-detect',
        onclick: () => void bus.send('deleteRepo', { key: projectKey(providerOf(cfg), cfg.projectId) }),
      },
      '↺',
    ),
  );

  const provider = providerOf(cfg);
  return h(
    'tr',
    {},
    h(
      'td',
      { class: 'repo-cell', title: `${PROVIDER_META[provider].name} · ${cfg.path}` },
      providerLogo(provider),
      h('span', { class: 'truncate' }, cfg.path),
    ),
    h('td', {}, fromInput),
    h('td', {}, deployInput),
    cell,
  );
}

export async function renderRepos(container: HTMLElement): Promise<void> {
  const repos = Object.values(await storage.get('repos')).sort((a, b) => a.path.localeCompare(b.path));

  container.replaceChildren(
    h('h2', {}, 'Repositories'),
    h(
      'div',
      { class: 'card stack' },
      h(
        'div',
        { class: 'small muted' },
        'Changes are tracked on the branch they merge into. Promotion is off by default: set “Promote from” (e.g. develop) to also follow develop → deploy branch promotion MRs / PRs.',
      ),
      repos.length
        ? h(
            'table',
            {},
            h('tr', {}, h('th', {}, 'Repo'), h('th', {}, 'Promote from'), h('th', {}, 'Promote to'), h('th', {})),
            repos.map(repoRow),
          )
        : h('div', { class: 'muted small' }, 'None yet.'),
    ),
  );
}
