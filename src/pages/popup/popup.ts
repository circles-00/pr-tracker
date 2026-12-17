import { connectedProviders } from '../../platform/accounts';
import { extension } from '../../platform/extension';
import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { stageText, timeAgo, type Tone } from '../../shared/format';
import { PROVIDER_META, PROVIDERS, projectKey, providerOf, type ProviderId } from '../../shared/providers';
import { coversPipeline, parseTarget, type Target } from '../../shared/target';
import type { Accounts, Settings } from '../../shared/types';
import { byId, h } from '../shared/dom';
import { providerLogo } from '../shared/logos';
import { createDeferredRenderer } from '../shared/storage-sync';
import { addWatchForm } from './add-form';
import { PIPELINE_TONES, pipelineCard, pipelineHeading, watchCard } from './cards';
import { feedSection } from './feed';

const main = byId('main');
const who = byId('who');
const pauseBtn = byId<HTMLButtonElement>('pause');
const refreshBtn = byId<HTMLButtonElement>('refresh');
const settingsBtn = byId<HTMLButtonElement>('settings');

settingsBtn.addEventListener('click', () => extension.openOptions());

refreshBtn.addEventListener('click', async () => {
  refreshBtn.disabled = true;
  refreshBtn.classList.add('spinning');
  await bus.send('tick').catch(() => undefined);
  refreshBtn.disabled = false;
  refreshBtn.classList.remove('spinning');
});

pauseBtn.addEventListener('click', async () => {
  const settings = await storage.get('settings');
  await bus.send('updateSettings', { patch: { paused: !settings.paused } });
});

let flashMessage: { text: string; until: number } | null = null;

async function currentTabTarget(providers: Settings['providers']): Promise<Target | null> {
  const url = await extension.activeTabUrl();
  return url ? parseTarget(url, providers) : null;
}

function accountAvatars(accounts: Accounts): HTMLElement[] {
  const connected = connectedProviders(accounts);

  const avatars: HTMLElement[] = connected.map((p) => {
    const account = accounts[p]!;
    const me = account.me;
    const label = `${me ? `@${me.username}` : 'Connected'} on ${PROVIDER_META[p].name}${account.error ? ' (needs attention)' : ''}`;

    return h(
      'button',
      {
        type: 'button',
        class: `acct${account.error ? ' err' : ''}`,
        title: label,
        'aria-label': label,
        onclick: () => extension.openOptions(account.error ? `connect-${p}` : undefined),
      },
      me?.avatarUrl ? h('img', { src: me.avatarUrl, alt: '' }) : h('span', { class: 'acct-empty' }),
      h('span', { class: 'acct-badge' }, providerLogo(p)),
    );
  });

  if (connected.length === 1) {
    const me = accounts[connected[0]]?.me;
    if (me) avatars.push(h('span', { class: 'truncate', title: `@${me.username}` }, `@${me.username}`));
  }

  return avatars;
}

function onboarding(): HTMLElement {
  return h(
    'div',
    { class: 'card onboarding stack' },
    h('div', { class: 'onboarding-logos' }, PROVIDERS.map((p) => providerLogo(p, 'plogo plogo-lg'))),
    h('strong', {}, 'Track your changes until they’re deployed'),
    h(
      'div',
      { class: 'small muted' },
      'Connect GitLab, GitHub, or both. Your merge and pull requests are picked up automatically.',
    ),
    h(
      'div',
      { class: 'onboarding-actions' },
      PROVIDERS.map((p) =>
        h(
          'button',
          {
            type: 'button',
            class: 'provider-btn',
            style: `--brand: ${PROVIDER_META[p].accent}`,
            onclick: () => extension.openOptions(`connect-${p}`),
          },
          providerLogo(p),
          `Connect ${PROVIDER_META[p].name}`,
        ),
      ),
    ),
  );
}

function disconnectedNotice(accounts: Accounts, watchProviders: Set<ProviderId>): HTMLElement | null {
  const orphaned = [...watchProviders].filter((p) => !accounts[p]);
  if (!orphaned.length) return null;

  return h(
    'div',
    { class: 'banner warn-banner small' },
    `Watches on ${orphaned.map((p) => PROVIDER_META[p].name).join(' and ')} are paused until you reconnect. `,
    h('a', { href: '#', onclick: () => extension.openOptions(`connect-${orphaned[0]}`) }, 'Reconnect'),
  );
}

async function render(): Promise<void> {
  const data = await storage.getMany(['accounts', 'watches', 'pipelineWatches', 'repos', 'settings', 'feed']);
  const { accounts, watches, pipelineWatches, repos, settings, feed } = data;

  const [tabTarget, historyData] = await Promise.all([
    currentTabTarget(settings.providers),
    bus.send('getHistory', { limit: 40 }).catch(() => ({ mrs: [], pipelines: [] })),
  ]);

  const { mrs: history, pipelines: pipelineHistory } = historyData;
  const tabMatch = tabTarget ? await bus.send('status', { target: tabTarget }).catch(() => null) : null;

  pauseBtn.textContent = settings.paused ? '▶' : '⏸';
  pauseBtn.title = settings.paused ? 'Resume checking' : 'Pause checking';
  who.replaceChildren(...accountAvatars(accounts));

  const connected = connectedProviders(accounts);
  if (!connected.length) {
    main.replaceChildren(onboarding());
    return;
  }

  const watchList = Object.values(watches).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pipeList = Object.values(pipelineWatches).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const watchProviders = new Set([...watchList, ...pipeList].map(providerOf));
  const multi = connected.length > 1 || watchProviders.size > 1;

  const tabState = !tabMatch ? 'unwatched' : tabMatch.finishedAt ? 'history' : 'active';

  const coveringMr =
    tabTarget?.kind === 'pipeline'
      ? watchList.find((w) => coversPipeline(w, tabTarget.provider, tabTarget.projectPath, tabTarget.id))
      : undefined;

  type HistoryRow = { provider: ProviderId; title: string; url: string; text: string; tone: Tone; at?: string };
  const rows: HistoryRow[] = [
    ...history.map((w) => ({
      provider: providerOf(w),
      title: w.title,
      url: w.webUrl,
      ...stageText(w, repos[projectKey(providerOf(w), w.projectId)]),
      at: w.finishedAt,
    })),
    ...pipelineHistory.map((w) => ({
      provider: providerOf(w),
      title: `${pipelineHeading(w)} · ${w.title}`,
      url: w.webUrl,
      text: w.status,
      tone: PIPELINE_TONES[w.status] ?? '',
      at: w.finishedAt,
    })),
  ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));

  const onAdded = (message: string) => {
    flashMessage = { text: message, until: Date.now() + 8000 };
    void render();
  };

  const authErrors = connected.filter((p) => accounts[p]?.error);
  const anyRepo = (provider: ProviderId, projectId: string | number) => repos[projectKey(provider, projectId)];

  const children = [
    ...authErrors.map((p) =>
      h(
        'div',
        { class: 'banner small' },
        providerLogo(p),
        ` ${accounts[p]!.error} `,
        h('a', { href: '#', onclick: () => extension.openOptions(`connect-${p}`) }, 'Reconnect'),
      ),
    ),
    disconnectedNotice(accounts, watchProviders),
    settings.paused && h('div', { class: 'pill warn' }, 'Paused, not checking for updates'),
    feedSection(feed),
    addWatchForm(tabTarget, tabState, onAdded),
    coveringMr &&
      h(
        'div',
        { class: 'card small' },
        `🔔 This ${tabTarget?.provider === 'github' ? 'run' : 'pipeline'} is watched as part of `,
        h('a', { href: coveringMr.webUrl, target: '_blank' }, `${coveringMr.title}`),
        '.',
      ),
    flashMessage && flashMessage.until > Date.now() && h('div', { class: 'card small flash' }, flashMessage.text),
    pipeList.length > 0 && h('div', { class: 'stack' }, pipeList.map((w) => pipelineCard(w, multi))),
    watchList.length > 0
      ? h('div', { class: 'stack' }, watchList.map((w) => watchCard(w, anyRepo(providerOf(w), w.projectId), multi)))
      : !pipeList.length &&
        h(
          'div',
          { class: 'empty small muted' },
          'Nothing being watched yet. Rules pick up your new MRs and PRs automatically.',
        ),
    rows.length > 0 &&
      h(
        'details',
        {},
        h('summary', {}, `History (${rows.length})`),
        rows.slice(0, 40).map((r) =>
          h(
            'div',
            { class: 'hist row small' },
            multi && providerLogo(r.provider),
            h('a', { class: 'grow truncate', href: r.url, target: '_blank', title: r.title }, r.title),
            h('span', { class: `pill ${r.tone}` }, r.text),
            h('span', { class: 'muted' }, timeAgo(r.at)),
          ),
        ),
      ),
  ].filter((node): node is HTMLElement => Boolean(node));

  main.replaceChildren(...children);
}

const scheduleRender = createDeferredRenderer(document, render);
storage.onChanged(() => scheduleRender());
void render();
