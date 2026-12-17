import { DEFAULT_NOTIFY } from './constants';
import type { ProviderId } from './providers';
import type { Rule } from './types';

export function globToRegex(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');

  return new RegExp(`^${escaped}$`, 'i');
}

export function ruleAppliesTo(rule: Rule, provider: ProviderId): boolean {
  return !rule.providers?.length || rule.providers.includes(provider);
}

export function ruleMatchesRepo(rule: Rule, path: string): boolean {
  const repos = rule.repos.filter((r) => r.trim());
  return repos.length === 0 || repos.some((g) => globToRegex(g).test(path));
}

export function ruleMatches(rule: Rule, cr: { targetBranch: string }, path: string): boolean {
  if (!ruleMatchesRepo(rule, path)) return false;

  const targets = rule.targetBranches.filter((t) => t.trim());
  return targets.length === 0 || targets.includes(cr.targetBranch);
}

export function createDefaultRule(name = 'All my MRs & PRs', targetBranches: string[] = []): Rule {
  return {
    id: crypto.randomUUID(),
    name,
    enabled: true,
    authors: ['me'],
    repos: ['*'],
    targetBranches,
    notify: { ...DEFAULT_NOTIFY },
    autoPromote: 'off',
    createdAt: new Date().toISOString(),
  };
}
