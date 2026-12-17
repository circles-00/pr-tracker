export const PROVIDERS = ['gitlab', 'github'] as const;

export type ProviderId = (typeof PROVIDERS)[number];

/** GitLab identifies projects by numeric id, GitHub by `owner/repo`. */
export type ProjectId = number | string;

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  defaultBaseUrl: string;
  /** Short name for a change request: MR or PR. */
  cr: 'MR' | 'PR';
  crLong: string;
  refSep: '!' | '#';
  /** What CI is called in status text. */
  ci: string;
  accent: string;
  keyPrefix: string;
  /** Finish a watch that reached the deploy branch when no CI ever reports on it. */
  finishWithoutCi: boolean;
  tokenPlaceholder: string;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  gitlab: {
    id: 'gitlab',
    name: 'GitLab',
    defaultBaseUrl: 'https://gitlab.com',
    cr: 'MR',
    crLong: 'merge request',
    refSep: '!',
    ci: 'pipeline',
    accent: '#fc6d26',
    keyPrefix: '',
    finishWithoutCi: false,
    tokenPlaceholder: 'glpat-…',
  },
  github: {
    id: 'github',
    name: 'GitHub',
    defaultBaseUrl: 'https://github.com',
    cr: 'PR',
    crLong: 'pull request',
    refSep: '#',
    ci: 'checks',
    accent: '#1f883d',
    keyPrefix: 'gh:',
    finishWithoutCi: true,
    tokenPlaceholder: 'ghp_…  or  github_pat_…',
  },
};

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

/** Records created before multi-provider support have no `provider` field: they are GitLab. */
export function providerOf(item: { provider?: ProviderId } | null | undefined): ProviderId {
  return item?.provider ?? 'gitlab';
}

export function projectKey(provider: ProviderId, projectId: ProjectId): string {
  return `${PROVIDER_META[provider].keyPrefix}${projectId}`;
}

export function crKey(provider: ProviderId, projectId: ProjectId, number: number): string {
  return `${projectKey(provider, projectId)}!${number}`;
}

export function pipelineKey(provider: ProviderId, projectId: ProjectId, pipelineId: number): string {
  return `${projectKey(provider, projectId)}#${pipelineId}`;
}

export function crRef(provider: ProviderId, projectPath: string, number: number): string {
  return `${projectPath}${PROVIDER_META[provider].refSep}${number}`;
}

export function shortCrRef(provider: ProviderId, number: number): string {
  return `${PROVIDER_META[provider].refSep}${number}`;
}

export function pipelineLabel(provider: ProviderId, pipeline: { id: number; label?: string }): string {
  return pipeline.label ?? (provider === 'github' ? `run #${pipeline.id}` : `pipeline #${pipeline.id}`);
}

export function samePath(provider: ProviderId, a: string, b: string): boolean {
  return provider === 'github' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function isDefaultHost(provider: ProviderId, baseUrl: string): boolean {
  return originOf(baseUrl) === originOf(PROVIDER_META[provider].defaultBaseUrl);
}

/** Origins the extension must be allowed to reach to talk to a provider at `baseUrl`. */
export function requiredOrigins(provider: ProviderId, baseUrl: string): string[] {
  const origin = originOf(baseUrl);
  if (!origin) return [];

  if (provider === 'github' && origin === 'https://github.com') {
    return ['https://github.com', 'https://api.github.com'];
  }

  return [origin];
}

export function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
