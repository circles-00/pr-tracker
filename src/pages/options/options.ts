import { ToastStackController } from '../../content/toast-stack';
import { storage } from '../../platform/storage';
import { isProviderId } from '../../shared/providers';
import { byId } from '../shared/dom';
import { createDeferredRenderer } from '../shared/storage-sync';
import { renderAbout } from './about';
import { openConnectPanel, renderAccounts } from './accounts';
import { renderGeneral } from './general';
import { initSectionNav } from './nav';
import { renderRepos } from './repos';
import { renderRules } from './rules';

const connectionEl = byId('connection');
const rulesEl = byId('rules');
const reposEl = byId('repos');
const generalEl = byId('general');
const aboutEl = byId('about');
const toastStack = new ToastStackController();

const scheduleAccounts = createDeferredRenderer(connectionEl, () => renderAccounts(connectionEl));
const scheduleRules = createDeferredRenderer(rulesEl, () => renderRules(rulesEl));
const scheduleRepos = createDeferredRenderer(reposEl, () => renderRepos(reposEl));
const scheduleGeneral = createDeferredRenderer(generalEl, () => renderGeneral(generalEl));

storage.onChanged((changes) => {
  void toastStack.onStorageChanged(changes);

  if (changes.settings) {
    scheduleAccounts();
    scheduleGeneral();
  }

  if (changes.accounts) {
    scheduleAccounts();
    scheduleRules();
  }
  if (changes.rules) scheduleRules();
  if (changes.repos) scheduleRepos();
});

/** `options.html#connect-github` (used by the popup) opens that provider's connect panel. */
function applyHash(): void {
  const provider = location.hash.match(/^#connect-(\w+)$/)?.[1];
  if (isProviderId(provider)) openConnectPanel(provider);
}

initSectionNav();
renderAbout(aboutEl);

void Promise.all([
  renderAccounts(connectionEl),
  renderRules(rulesEl),
  renderRepos(reposEl),
  renderGeneral(generalEl),
]).then(applyHash);

window.addEventListener('hashchange', applyHash);
