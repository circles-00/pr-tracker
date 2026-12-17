import type { DeviceFlowStart } from '../../api/auth';
import { newTokenUrl, oauthAppsUrl, redirectUri } from '../../api/urls';
import { extension } from '../../platform/extension';
import { bus } from '../../platform/messaging';
import { storage } from '../../platform/storage';
import { timeAgo } from '../../shared/format';
import {
  hostOf,
  isDefaultHost,
  PROVIDER_META,
  PROVIDERS,
  requiredOrigins,
  type ProviderId,
} from '../../shared/providers';
import type { Account, Settings } from '../../shared/types';
import { h } from '../shared/dom';
import { providerLogo } from '../shared/logos';

type Method = 'token' | 'oauth';
type Tone = 'info' | 'ok' | 'error';

interface DeviceState extends DeviceFlowStart {
  expiresAt: number;
}

/** UI state lives outside the DOM so storage-driven re-renders never lose what the user typed. */
const ui = {
  container: null as HTMLElement | null,
  open: null as ProviderId | null,
  method: { gitlab: 'token', github: 'token' } as Record<ProviderId, Method>,
  token: { gitlab: '', github: '' } as Record<ProviderId, string>,
  baseUrl: {} as Partial<Record<ProviderId, string>>,
  clientId: {} as Partial<Record<ProviderId, string>>,
  busy: false,
  status: null as { text: string; tone: Tone } | null,
  device: null as DeviceState | null,
  confirmDisconnect: null as ProviderId | null,
  justConnected: null as ProviderId | null,
};

const BLURB: Record<ProviderId, string> = {
  gitlab: 'Merge requests and pipelines, with optional develop → master promotion.',
  github: 'Pull requests and Actions runs, with optional auto-merged promotion PRs.',
};

const STATIC_HOSTS: ReadonlySet<string> = new Set(['https://gitlab.com']);

function rerender(): void {
  if (ui.container) void renderAccounts(ui.container);
}

function setStatus(text: string, tone: Tone = 'info'): void {
  ui.status = { text, tone };
  rerender();
}

function brandStyle(provider: ProviderId): string {
  return `--brand: ${PROVIDER_META[provider].accent}`;
}

function parseHttpsBaseUrl(provider: ProviderId, raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const name = PROVIDER_META[provider].name;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Enter a valid ${name} URL (e.g. ${PROVIDER_META[provider].defaultBaseUrl}).`);
  }

  if (parsed.protocol !== 'https:') throw new Error(`${name} URL must use https://.`);
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

export function openConnectPanel(provider: ProviderId): void {
  ui.open = provider;
  ui.status = null;
  ui.confirmDisconnect = null;
  rerender();
  requestAnimationFrame(() => document.getElementById('connect-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}

function closePanel(): void {
  ui.open = null;
  ui.status = null;
  ui.device = null;
  rerender();
}

/**
 * Runs a connect step from a click. `fn` starts synchronously so that its first await (the host
 * permission prompt) still counts as part of the user's gesture.
 */
function act(fn: () => Promise<void>): void {
  if (ui.busy) return;
  ui.busy = true;
  ui.status = { text: 'Working…', tone: 'info' };

  const work = fn();
  rerender();

  work
    .catch((err: unknown) => {
      ui.status = { text: err instanceof Error ? err.message : String(err), tone: 'error' };
    })
    .finally(() => {
      ui.busy = false;
      rerender();
    });
}

/** Asks for host access (first await!), then saves the server URL and client id. */
async function prepare(provider: ProviderId, settings: Settings): Promise<string> {
  const baseUrl = parseHttpsBaseUrl(provider, ui.baseUrl[provider] ?? settings.providers[provider].baseUrl);
  const origins = requiredOrigins(provider, baseUrl).filter((o) => !STATIC_HOSTS.has(o));

  const granted = await extension.requestOriginPermissions(origins);
  if (!granted) {
    throw new Error(`PR Tracker needs access to ${hostOf(baseUrl)} to talk to ${PROVIDER_META[provider].name}.`);
  }

  await bus.send('updateProviderSettings', {
    provider,
    patch: {
      baseUrl,
      oauthClientId: (ui.clientId[provider] ?? settings.providers[provider].oauthClientId).trim(),
    },
  });
  await bus.send('syncContentScripts');
  return baseUrl;
}

function connected(provider: ProviderId): void {
  ui.open = null;
  ui.device = null;
  ui.token[provider] = '';
  ui.status = null;
  ui.justConnected = provider;
  setTimeout(() => {
    if (ui.justConnected === provider) {
      ui.justConnected = null;
      rerender();
    }
  }, 4000);
}

function connectWithToken(provider: ProviderId, settings: Settings): void {
  act(async () => {
    await prepare(provider, settings);
    await bus.send('signInToken', { provider, token: ui.token[provider] });
    connected(provider);
  });
}

function createToken(provider: ProviderId, settings: Settings): void {
  act(async () => {
    const baseUrl = await prepare(provider, settings);
    await bus.send('expectToken', { provider });
    await extension.openTab(newTokenUrl(provider, baseUrl));
    ui.status = {
      text: `Waiting for your new token… After you create it, click “Use token” in the banner on the ${PROVIDER_META[provider].name} page, or paste it below.`,
      tone: 'info',
    };
  });
}

function signInGitLabOAuth(settings: Settings): void {
  act(async () => {
    await prepare('gitlab', settings);
    await bus.send('signInGitLabOAuth');
    connected('gitlab');
  });
}

function startDeviceFlow(settings: Settings): void {
  act(async () => {
    await prepare('github', settings);
    const start = await bus.send('githubDeviceStart');
    ui.device = { ...start, expiresAt: Date.now() + start.expiresIn * 1000 };
    ui.status = null;
    void pollDevice(start.deviceCode, start.interval);
  });
}

async function pollDevice(deviceCode: string, initialInterval: number): Promise<void> {
  let interval = initialInterval;

  while (ui.device?.deviceCode === deviceCode) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    const device = ui.device;
    if (device?.deviceCode !== deviceCode) return;

    if (Date.now() > device.expiresAt) {
      ui.device = null;
      setStatus('The code expired before it was approved. Start again.', 'error');
      return;
    }

    try {
      const res = await bus.send('githubDevicePoll', { deviceCode });
      if (res.status === 'slow_down') interval += 5;
      if (res.status === 'done') {
        if (ui.device?.deviceCode === deviceCode) connected('github');
        rerender();
        return;
      }
    } catch (err) {
      if (ui.device?.deviceCode !== deviceCode) return;
      ui.device = null;
      setStatus(err instanceof Error ? err.message : String(err), 'error');
      return;
    }
  }
}

function copyButton(text: string, label = 'Copy'): HTMLButtonElement {
  const btn = h(
    'button',
    {
      type: 'button',
      class: 'small',
      onclick: async () => {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied ✓';
        setTimeout(() => {
          btn.textContent = label;
        }, 1500);
      },
    },
    label,
  );
  return btn;
}

function statusPill(text: string, tone: '' | 'ok' | 'bad'): HTMLElement {
  return h('span', { class: `conn-status ${tone}` }, text);
}

function cardHead(provider: ProviderId, host: string, pill: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: 'provider-head' },
    h('div', { class: 'provider-tile' }, providerLogo(provider, 'plogo plogo-lg')),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'provider-name' }, PROVIDER_META[provider].name),
      h('div', { class: 'provider-host' }, host),
    ),
    pill,
  );
}

function connectedCard(provider: ProviderId, account: Account, settings: Settings): HTMLElement {
  const { name } = PROVIDER_META[provider];
  const baseUrl = settings.providers[provider].baseUrl;
  const me = account.me;
  const confirming = ui.confirmDisconnect === provider;

  const footer = confirming
    ? h(
        'div',
        { class: 'provider-actions confirm' },
        h('span', { class: 'small grow' }, `Disconnect ${name}? Its watches pause until you reconnect.`),
        h(
          'button',
          {
            type: 'button',
            class: 'small',
            onclick: () => {
              ui.confirmDisconnect = null;
              rerender();
            },
          },
          'Cancel',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'small danger',
            onclick: () => {
              ui.confirmDisconnect = null;
              void bus.send('signOut', { provider });
            },
          },
          'Disconnect',
        ),
      )
    : h(
        'div',
        { class: 'provider-actions' },
        h('span', { class: 'small muted grow' }, `Connected ${timeAgo(account.connectedAt)}`),
        account.error &&
          h('button', { type: 'button', class: 'small btn-brand', onclick: () => openConnectPanel(provider) }, 'Reconnect'),
        h(
          'button',
          {
            type: 'button',
            class: 'small ghost danger',
            onclick: () => {
              ui.confirmDisconnect = provider;
              rerender();
            },
          },
          'Disconnect',
        ),
      );

  return h(
    'div',
    {
      class: `provider-card connected${ui.justConnected === provider ? ' just-connected' : ''}${account.error ? ' has-error' : ''}`,
      style: brandStyle(provider),
    },
    cardHead(provider, hostOf(baseUrl), account.error ? statusPill('Needs attention', 'bad') : statusPill('Connected', 'ok')),
    h(
      'a',
      { class: 'account', href: me ? new URL(`/${me.username}`, baseUrl).toString() : baseUrl, target: '_blank' },
      me?.avatarUrl ? h('img', { class: 'avatar-lg', src: me.avatarUrl, alt: '' }) : h('span', { class: 'avatar-lg avatar-empty' }),
      h(
        'div',
        { class: 'grow account-text' },
        h('strong', { class: 'truncate' }, me?.name ?? 'Loading profile…'),
        h(
          'div',
          { class: 'small muted truncate' },
          me ? `@${me.username}` : '',
          ' · ',
          account.auth.kind === 'oauth' ? 'OAuth' : 'access token',
        ),
      ),
      h('span', { class: 'account-arrow' }, '↗'),
    ),
    account.error && h('div', { class: 'banner small' }, account.error),
    footer,
  );
}

function disconnectedCard(provider: ProviderId, settings: Settings): HTMLElement {
  const { name } = PROVIDER_META[provider];
  const selected = ui.open === provider;

  return h(
    'div',
    { class: `provider-card${selected ? ' selected' : ''}`, style: brandStyle(provider) },
    cardHead(provider, hostOf(settings.providers[provider].baseUrl), statusPill('Not connected', '')),
    h('div', { class: 'provider-blurb' }, BLURB[provider]),
    h(
      'div',
      { class: 'provider-actions' },
      selected
        ? h('button', { type: 'button', class: 'grow', onclick: closePanel }, 'Cancel')
        : h('button', { type: 'button', class: 'btn-brand grow', onclick: () => openConnectPanel(provider) }, `Connect ${name}`),
    ),
  );
}

function serverField(provider: ProviderId, settings: Settings): HTMLElement {
  const current = ui.baseUrl[provider] ?? settings.providers[provider].baseUrl;
  const input = h('input', {
    type: 'text',
    value: current,
    spellcheck: 'false',
    placeholder: PROVIDER_META[provider].defaultBaseUrl,
    oninput: (e) => {
      ui.baseUrl[provider] = (e.target as HTMLInputElement).value;
    },
  });

  const label = provider === 'github' ? 'GitHub Enterprise Server' : 'Self-hosted GitLab';

  return h(
    'details',
    { class: 'server', open: !isDefaultHost(provider, current) },
    h('summary', { class: 'small muted' }, `Server: ${hostOf(current)} · ${label}?`),
    h(
      'div',
      { class: 'field mt-sm' },
      h('label', { class: 'small' }, 'Server URL'),
      input,
    ),
  );
}

function methodTabs(provider: ProviderId): HTMLElement {
  const tab = (method: Method, label: string, extra?: HTMLElement) =>
    h(
      'button',
      {
        type: 'button',
        role: 'tab',
        'aria-selected': String(ui.method[provider] === method),
        class: ui.method[provider] === method ? 'active' : '',
        onclick: () => {
          ui.method[provider] = method;
          ui.status = null;
          rerender();
        },
      },
      label,
      extra,
    );

  return h(
    'div',
    { class: 'segmented', role: 'tablist' },
    tab('token', 'Access token', h('span', { class: 'tag-recommended' }, 'Fastest')),
    tab('oauth', provider === 'github' ? 'OAuth app (device code)' : 'OAuth app'),
  );
}

function tokenSteps(provider: ProviderId, settings: Settings): HTMLElement {
  const { name, tokenPlaceholder } = PROVIDER_META[provider];
  const scopes = provider === 'github' ? ['repo', 'read:user'] : ['api'];

  const input = h('input', {
    type: 'password',
    value: ui.token[provider],
    placeholder: tokenPlaceholder,
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: (e) => {
      ui.token[provider] = (e.target as HTMLInputElement).value;
    },
    onkeydown: (e) => {
      if (e.key === 'Enter') connectWithToken(provider, settings);
    },
  });

  return h(
    'ol',
    { class: 'howto' },
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, `Create a token on ${name}`),
      h(
        'div',
        { class: 'small muted' },
        'Opens a pre-filled form with ',
        ...scopes.flatMap((s, i) => [i ? ' and ' : '', h('code', {}, s)]),
        ` ${scopes.length > 1 ? 'scopes' : 'scope'}. After you create it, a “Use token” banner appears on that page.`,
      ),
      h(
        'div',
        { class: 'row mt-sm' },
        h('button', { type: 'button', disabled: ui.busy, onclick: () => createToken(provider, settings) }, `Create token on ${name} ↗`),
      ),
    ),
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, 'Or paste one you already have'),
      h(
        'div',
        { class: 'row mt-sm' },
        input,
        h(
          'button',
          { type: 'button', class: 'btn-brand', disabled: ui.busy, onclick: () => connectWithToken(provider, settings) },
          ui.busy ? 'Connecting…' : 'Connect',
        ),
      ),
    ),
  );
}

function clientIdInput(provider: ProviderId, settings: Settings, placeholder: string): HTMLInputElement {
  return h('input', {
    type: 'text',
    value: ui.clientId[provider] ?? settings.providers[provider].oauthClientId,
    placeholder,
    spellcheck: 'false',
    oninput: (e) => {
      ui.clientId[provider] = (e.target as HTMLInputElement).value;
    },
  });
}

function gitlabOAuthSteps(settings: Settings): HTMLElement {
  const baseUrl = ui.baseUrl.gitlab ?? settings.providers.gitlab.baseUrl;
  const redirect = redirectUri();

  return h(
    'ol',
    { class: 'howto' },
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, 'Register an application'),
      h(
        'div',
        { class: 'small' },
        h('a', { href: oauthAppsUrl('gitlab', baseUrl), target: '_blank' }, 'Open GitLab → Applications ↗'),
        ' and click ',
        h('strong', {}, 'Add new application'),
        '.',
      ),
      h(
        'ul',
        { class: 'spec small' },
        h('li', {}, h('span', { class: 'muted' }, 'Name'), h('code', {}, 'PR Tracker')),
        h('li', {}, h('span', { class: 'muted' }, 'Redirect URI'), h('code', {}, redirect), copyButton(redirect)),
        h('li', {}, h('span', { class: 'muted' }, 'Confidential'), 'unticked'),
        h('li', {}, h('span', { class: 'muted' }, 'Scopes'), h('code', {}, 'api')),
      ),
      h('div', { class: 'small muted' }, 'Already have one? Make sure its Callback URL matches the Redirect URI exactly.'),
    ),
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, 'Paste the Application ID'),
      h(
        'div',
        { class: 'row mt-sm' },
        clientIdInput('gitlab', settings, 'Application ID'),
        h(
          'button',
          { type: 'button', class: 'btn-brand', disabled: ui.busy, onclick: () => signInGitLabOAuth(settings) },
          'Sign in with GitLab',
        ),
      ),
    ),
  );
}

function deviceView(device: DeviceState): HTMLElement {
  return h(
    'div',
    { class: 'device', 'aria-live': 'polite' },
    h('div', { class: 'small muted' }, 'Enter this code on GitHub to authorize PR Tracker'),
    h('div', { class: 'device-code' }, device.userCode),
    h(
      'div',
      { class: 'row device-actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'btn-brand',
          onclick: async () => {
            await navigator.clipboard.writeText(device.userCode).catch(() => undefined);
            await extension.openTab(device.verificationUri);
          },
        },
        'Copy code & open GitHub ↗',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'ghost',
          onclick: () => {
            ui.device = null;
            rerender();
          },
        },
        'Cancel',
      ),
    ),
    h('div', { class: 'row small muted waiting' }, h('span', { class: 'spinner' }), 'Waiting for you to approve on GitHub…'),
  );
}

function githubOAuthSteps(settings: Settings): HTMLElement {
  const baseUrl = ui.baseUrl.github ?? settings.providers.github.baseUrl;
  const redirect = redirectUri();

  return h(
    'ol',
    { class: 'howto' },
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, 'Register an OAuth app'),
      h(
        'div',
        { class: 'small' },
        h('a', { href: oauthAppsUrl('github', baseUrl), target: '_blank' }, 'Open GitHub → New OAuth app ↗'),
      ),
      h(
        'ul',
        { class: 'spec small' },
        h('li', {}, h('span', { class: 'muted' }, 'Application name'), h('code', {}, 'PR Tracker')),
        h('li', {}, h('span', { class: 'muted' }, 'Homepage URL'), h('code', {}, baseUrl)),
        h('li', {}, h('span', { class: 'muted' }, 'Callback URL'), h('code', {}, redirect), copyButton(redirect)),
        h('li', {}, h('span', { class: 'muted' }, 'Device Flow'), h('strong', {}, 'Enable Device Flow'), ' ticked'),
      ),
      h('div', { class: 'small muted' }, 'No client secret needed: you approve the sign-in with a one-time code.'),
    ),
    h(
      'li',
      {},
      h('div', { class: 'step-title' }, ui.device ? 'Approve on GitHub' : 'Paste the Client ID'),
      ui.device
        ? deviceView(ui.device)
        : h(
            'div',
            { class: 'row mt-sm' },
            clientIdInput('github', settings, 'Client ID (Ov23li…)'),
            h(
              'button',
              { type: 'button', class: 'btn-brand', disabled: ui.busy, onclick: () => startDeviceFlow(settings) },
              'Sign in with GitHub',
            ),
          ),
    ),
  );
}

function connectPanel(provider: ProviderId, settings: Settings): HTMLElement {
  const { name } = PROVIDER_META[provider];
  const body =
    ui.method[provider] === 'token'
      ? tokenSteps(provider, settings)
      : provider === 'github'
        ? githubOAuthSteps(settings)
        : gitlabOAuthSteps(settings);

  return h(
    'div',
    { class: 'connect-panel', id: 'connect-panel', style: brandStyle(provider) },
    h(
      'div',
      { class: 'row' },
      providerLogo(provider, 'plogo plogo-md'),
      h('h3', { class: 'grow' }, `Connect ${name}`),
      h('button', { type: 'button', class: 'ghost', title: 'Close', 'aria-label': 'Close', onclick: closePanel }, '✕'),
    ),
    h('div', { class: 'row wrap' }, methodTabs(provider)),
    body,
    serverField(provider, settings),
    ui.status && h('div', { class: `status-line ${ui.status.tone}`, 'aria-live': 'polite' }, ui.status.text),
  );
}

export async function renderAccounts(container: HTMLElement): Promise<void> {
  ui.container = container;
  const { settings, accounts } = await storage.getMany(['settings', 'accounts']);
  const connectedCount = PROVIDERS.filter((p) => accounts[p]).length;

  // A provider that just got connected elsewhere (e.g. the in-page token banner) closes its panel.
  if (ui.open && accounts[ui.open] && !accounts[ui.open]?.error) {
    ui.open = null;
    ui.device = null;
    ui.status = null;
  }

  container.replaceChildren(
    h(
      'div',
      { class: 'section-head' },
      h('h2', {}, 'Accounts'),
      h(
        'span',
        { class: 'small muted' },
        connectedCount
          ? `${connectedCount} of ${PROVIDERS.length} connected · one account per provider`
          : 'Connect GitLab, GitHub, or both. Rules and watches work across all of them.',
      ),
    ),
    h(
      'div',
      { class: 'provider-grid' },
      PROVIDERS.map((p) => {
        const account = accounts[p];
        return account ? connectedCard(p, account, settings) : disconnectedCard(p, settings);
      }),
    ),
    ui.open ? connectPanel(ui.open, settings) : '',
  );
}
