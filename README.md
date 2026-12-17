<p align="center">
  <img src="docs/icon.png" alt="PR Tracker logo" width="84" height="84">
</p>

<h1 align="center">PR Tracker</h1>

<p align="center">
  <strong>Know when your merge and pull requests are actually deployed.</strong><br>
  A Chrome extension for GitLab and GitHub that follows each change from review to a passing deploy pipeline.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#connect-an-account">Connect an account</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <a href="https://github.com/circles-00/pr-tracker/actions/workflows/release.yml"><img src="https://github.com/circles-00/pr-tracker/actions/workflows/release.yml/badge.svg" alt="Release workflow"></a>
  <a href="https://github.com/circles-00/pr-tracker/releases/latest"><img src="https://img.shields.io/github/v/release/circles-00/pr-tracker?label=release&color=fc6d26" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/providers-GitLab%20%7C%20GitHub-2b2b36" alt="Providers: GitLab and GitHub">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4c6ef5" alt="Chrome Manifest V3">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-34d399" alt="MIT license"></a>
</p>

Merging a merge request or pull request is rarely the end of the story. The target branch still has to build, and in a two-branch flow such as `develop` and `master`, the change still has to be promoted. PR Tracker watches every step in the background and notifies you when something needs your attention and when your change is deployed.

Connect **GitLab**, **GitHub**, or both, with one account per provider. Self-hosted GitLab and GitHub Enterprise Server are supported.

<table>
  <tr>
    <td width="36%"><img src="docs/screenshots/popup.png" alt="Popup with GitLab and GitHub watches, notifications and deployment progress"></td>
    <td><img src="docs/screenshots/options.png" alt="Settings with connected GitLab and GitHub accounts and a rule"></td>
  </tr>
</table>

<details>
<summary><strong>More screenshots</strong></summary>

| Repositories | History |
| --- | --- |
| ![Per-repository target branches and promotion settings](docs/screenshots/repositories.png) | ![History across GitLab and GitHub](docs/screenshots/popup-history.png) |

| Connect with an access token | Connect with a device code |
| --- | --- |
| ![Connect GitHub with an access token](docs/screenshots/connect.png) | ![Connect GitHub with a one-time device code](docs/screenshots/connect-github-device.png) |

| In-page buttons on GitLab | In-page buttons on GitHub |
| --- | --- |
| ![Watch MR button](docs/screenshots/watch-mr-button.png) ![Watch pipeline button](docs/screenshots/watch-pipeline-button.png) | ![Watch PR button](docs/screenshots/watch-pr-button-github.png) ![Watch run button](docs/screenshots/watch-run-button-github.png) |

</details>

## Highlights

| Area | What you get |
| --- | --- |
| **GitLab and GitHub** | One popup, notification feed and set of rules for merge requests, pull requests, GitLab pipelines and GitHub Actions runs. |
| **Tracking until deployed** | Each change is followed from open, to merged into its target branch, to a passing pipeline or set of checks on that branch. |
| **Per-repository target branches** | Each repository learns which branches its MRs and PRs usually target, so nothing assumes `master`. Edit them by hand or detect them again at any time. |
| **Optional promotion** | For `develop` to `master` flows, enable promotion per repository. PR Tracker can ask before promoting, or open the promotion MR / PR and enable auto-merge for you. Off by default. |
| **Review activity** | Notifications for failed pipelines or checks, new unresolved review threads, and required approvals. |
| **Standalone runs** | Watch any GitLab pipeline or GitHub Actions run and get notified when it passes, fails (with the failed job names), is canceled, or waits on a manual step. |
| **In-page controls** | A watch button and notification toasts directly on GitLab and GitHub pages. |

## Install

### Recommended: packaged extension (.crx)

1. Download `pr-tracker-v*.crx` from the [latest release](https://github.com/circles-00/pr-tracker/releases/latest).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Drag the `.crx` file onto the extensions page and confirm **Add extension**.

Installed this way, PR Tracker keeps itself up to date from GitHub Releases. **Settings › About** can also check for a new version on demand.

> **Note:** Chrome on Windows and macOS may refuse or disable extensions packaged outside the Chrome Web Store. If that happens, use the unpacked build below.

### Alternative: unpacked build (.zip)

1. Download `pr-tracker-v*.zip` from the [latest release](https://github.com/circles-00/pr-tracker/releases/latest) and extract it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.

### Alternative: build from source

Requires Node.js 24 or later.

```sh
npm install
npm run build
```

Then load the `dist/` directory with **Load unpacked**.

## Connect an account

Settings opens automatically after installation, and is also available from the gear icon in the popup. Under **Accounts**, choose **Connect GitLab** or **Connect GitHub**. Each provider offers two methods.

### Access token (recommended)

1. Click **Create token**. The provider's token page opens with the name and scopes filled in: `api` on GitLab, `repo` and `read:user` on GitHub.
2. Create the token. A **Use token** banner appears on that page; one click connects the account.

You can also paste an existing token into the connect panel. GitHub fine-grained tokens work when they grant read and write access to pull requests and read access to contents, actions and commit statuses.

### OAuth application

**GitLab** uses OAuth with PKCE:

1. Open **User settings › Applications** on your GitLab instance and add a new application named `PR Tracker`.
2. Set the redirect URI to the one shown in the connect panel, clear **Confidential**, and select the `api` scope.
3. Paste the **Application ID** and click **Sign in with GitLab**.

**GitHub** uses the device flow, so no client secret is stored:

1. [Register a new OAuth app](https://github.com/settings/applications/new) and select **Enable Device Flow**.
2. Paste its **Client ID** and click **Sign in with GitHub**.
3. Enter the one-time code shown in the panel on GitHub.

For self-hosted GitLab or GitHub Enterprise Server, set the server URL under **Server** in the connect panel. Chrome asks for permission to access that host the first time.

## Configuration

### Rules

Rules decide which MRs and PRs are watched automatically. A rule matches by provider, author (`me` resolves to your username on each provider), repository glob such as `my-group/*`, and optionally target branch. When you connect a provider that no rule covers yet, a default rule is created for it. MRs and PRs can also be added manually from the in-page watch button or by pasting a URL into the popup.

### Repositories

Every repository a watched change belongs to appears under **Repositories**:

- **Target branches** are detected from the repository's last 50 MRs or PRs, choosing the fewest branches that cover most of them. Only changes into these branches are picked up by rules; an empty list means any branch. Edit the list, use **Detect** on a single repository, or **Refresh all**.
- **Promotion** is off until you set a source branch, for example `develop` to `master`.

### Notifications

Desktop notifications and in-page toasts can be toggled independently, and the toast position is configurable. Unread notifications stay at the top of the popup, and the toolbar badge shows how many there are. Each rule controls which stages notify you.

## How tracking works

| Provider | Merge request / pull request | CI signal |
| --- | --- | --- |
| GitLab | Merge request state and merge commit | Pipeline for the merge commit on the target branch |
| GitHub | Pull request state and merge commit | All Actions runs for the commit, falling back to commit checks and statuses |

A change counts as deployed once its target branch reports success for a commit that contains it. On GitHub, a repository without any CI is considered deployed 30 minutes after the merge. Watches that are not deployed within seven days move to history. Polling uses `chrome.alarms` while Chrome is running and catches up after a restart.

## Privacy & scope

PR Tracker is an independent project and is not affiliated with GitLab or GitHub.

All data stays in your browser. Accounts, rules and active watches are kept in `chrome.storage.local`, and history in IndexedDB. The extension only talks to the GitLab and GitHub hosts you connect, plus the GitHub releases API when you check for updates. Promotion MRs and PRs are created and merged only when you enable promotion for a repository, and source branches are never deleted.

## Development

```sh
npm run watch          # rebuild on file changes
npm run typecheck      # TypeScript check
npm test               # state machine and provider client tests
npm run build:release  # minified build without the development key or source maps
npm run pack           # package dist/ into release/*.zip and release/*.crx
```

Provider adapters live in `src/api/`, the tracking state machine in `src/domain/`, the background service worker in `src/background/`, page integrations in `src/content/`, and the popup and settings UI in `src/pages/`.

This repository is provided as is and is maintained on a best-effort basis.

## License

Licensed under the [MIT License](LICENSE).
