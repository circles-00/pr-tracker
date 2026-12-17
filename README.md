# PR Tracker

Chrome extension for tracking GitLab merge requests and GitHub pull requests from merge until deployed, with optional automatic branch promotion and pipeline / Actions notifications. Connect GitLab, GitHub, or both (one account per provider).

## Why

In teams using a two-branch release flow (for example `develop -> master`), merging a feature MR into `develop` does not mean the change is deployed yet — its pipeline still has to pass, and in a promotion flow it also has to be promoted and pass the deploy branch pipeline. Even on simpler single-branch repos (`feature -> main/master`), you still have to keep checking whether the post-merge pipeline passed.

PR Tracker follows each MR through every stage in the background and notifies you when something needs attention or when your change is actually deployed.

> **Branch promotion is off by default.** Each MR / PR is tracked on the branch it merges into, and counts as deployed when that branch's pipeline (GitLab) or checks (GitHub) pass. To follow a `develop -> master` flow, set **Promote from** for that repository in Settings → Repositories, then choose `ask` or `on` for **Auto-promote** per rule or per MR / PR.

## Screenshots

| GitLab + GitHub, side by side | History |
| :---: | :---: |
| ![Popup with GitLab and GitHub watches](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/popup.png) | ![History across providers](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/popup-history.png) |

| Accounts & rules | Per-repository target branches & promotion |
| :---: | :---: |
| ![Settings: accounts and rules](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/options.png) | ![Repositories with detected target branches](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/repositories.png) |

| Connect GitHub with a token | Connect GitHub with a device code |
| :---: | :---: |
| ![Connect GitHub panel](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/connect.png) | ![GitHub device-code sign-in](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/connect-github-device.png) |

| In-page buttons on GitLab | In-page buttons on GitHub |
| :---: | :---: |
| ![Watch MR button](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/watch-mr-button.png) ![Watch pipeline button](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/watch-pipeline-button.png) | ![Watch PR button](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/watch-pr-button-github.png) ![Watch run button](https://raw.githubusercontent.com/circles-00/pr-tracker/main/docs/screenshots/watch-run-button-github.png) |

## Features

- **GitLab and GitHub:** Connect one account per provider, or both at once. MRs and PRs, pipelines and Actions runs share one popup, feed and set of rules.
- **End-to-end MR / PR tracking:** Follows each MR / PR through `open` -> `<target branch>` -> `deployed`, where the target branch's pipeline or checks decide when it's deployed. Repos with promotion enabled go through `open` -> `develop` -> `promotion MR` -> `master/main` -> `deployed`.
- **Optional auto-promotion:** Configure per rule or per MR to either just watch (`off`), prompt you with a "Promote now" button (`ask`), or automatically open the `develop -> master` MR and enable auto-merge (`on`). Source branches are never deleted.
- **Standalone pipeline tracking:** Watch any individual GitLab pipeline or GitHub Actions run and get notified when it passes, fails (with failed job names), is canceled, or waits on a manual job.
- **Rules:** Automatically pick up new MRs and PRs by provider, author (`me` or specific usernames), repository glob patterns, and target branches. Rules can also list target branches, but usually you don't need to: each repository has its own.
- **Notifications:** Desktop notifications, customizable in-page toasts on GitLab and GitHub tabs (configurable corner in Settings), and an unread notification feed in the popup.
- **Per-repository target branches:** Each repository detects the branches its MRs / PRs usually go to (no assumed `master`), and only MRs / PRs into those branches are picked up automatically. Edit them in Settings → Repositories, press **↻ Detect** on one repo, or **↻ Refresh all**.
- **Per-repo promotion:** Turn on `develop -> master/main` promotion for individual repositories in Settings.
- **Local storage:** Active watches and settings live in `chrome.storage.local`; completed history and seen records are stored in IndexedDB.

## Install

Requires Node.js 24+.

```sh
npm install
npm run build
```

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `dist/` directory.

## Connect GitHub

Open **Settings → Accounts** and click **Connect GitHub** (or the button in the popup). Chrome asks for access to `github.com` the first time; GitHub Enterprise Server works too — expand **Server** in the connect panel.

- **Access token (fastest):** click **Create token on GitHub** — the form opens with the `repo` and `read:user` scopes ticked. After you click *Generate token*, a **Use token** banner appears on the page. Fine-grained tokens work too if they grant Pull requests (read & write), Contents, Actions and Commit statuses (read).
- **OAuth app (device code):** create an OAuth app at `https://github.com/settings/applications/new`, tick **Enable Device Flow**, paste its **Client ID** and click **Sign in with GitHub**. Approve the one-time code on GitHub; no client secret needed.

On GitHub, a PR's "pipeline" is the roll-up of all Actions runs for a commit (falling back to commit checks and statuses). Promotion PRs are merged with a merge commit, via GitHub auto-merge when the repo allows it. Repos with no CI at all are marked shipped 30 minutes after reaching the deploy branch.

## Connect GitLab

Open the extension's **Settings** page (opens automatically on install, or via the gear icon in the popup). Self-hosted HTTPS GitLab instances can be configured under **Self-hosted GitLab**.

### Option 1: OAuth (PKCE)

1. Open `https://gitlab.com/-/user_settings/applications` (or your self-hosted equivalent) and click **Add new application**.
2. Set **Name** to `PR Tracker`.
3. Set **Redirect URI** to the URI shown on the Settings page (`https://mfpgjodmbbmbhbnfacmmoigecjifiolj.chromiumapp.org/` for dev builds).
4. Uncheck **Confidential** and leave device authorization grant unchecked.
5. Check the `api` scope and save.
6. Paste the **Application ID** into Settings and click **Sign in with GitLab**.

### Option 2: Personal Access Token

1. Click **Create token on GitLab** in Settings to open the GitLab token form pre-filled with the `api` scope.
2. Create the token, then click **Use token** in the banner on the GitLab page (or paste the token manually in Settings).

## Usage

- **Automatic tracking:** On first sign-in, a default `"All my MRs"` rule is created. Adjust or add rules in Settings.
- **Manual tracking:** Use the floating watch button on any GitLab MR / pipeline page or GitHub PR / Actions run page, or paste the URL in the popup.
- **Rules per provider:** Each rule can target GitLab, GitHub, or both. `me` resolves to your username on each provider.
- **Notifications & toasts:** Toggle system notifications, in-page GitLab toasts, and toast corner position (`Bottom right`, `Bottom left`, `Top right`, `Top left`) in Settings.

Polling runs via `chrome.alarms` while Chrome is open and catches up automatically when Chrome restarts.

## Development

```sh
npm run watch          # rebuild on file changes (scripts + static assets)
npm run typecheck      # TypeScript check
npm test               # run state-machine and client tests
npm run build:release  # minified build without dev manifest key or sourcemaps
npm run pack           # package dist/ into release/*.zip and release/*.crx
```

## Maintenance

This repository is provided as-is and will not be actively maintained unless critical issues need attention.

## License

[MIT](LICENSE)
