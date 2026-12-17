import type { DeviceFlowStart } from '../api/auth';
import type { ProviderId } from './providers';
import type { Target } from './target';
import type {
  AddResult,
  Me,
  PipelineWatch,
  ProviderSettings,
  RepoConfig,
  Rule,
  Settings,
  TargetBranchStats,
  Watch,
  WatchPatch,
} from './types';

export type DevicePollResponse = { status: 'pending' | 'slow_down' } | { status: 'done'; me: Me };

export interface MessageMap {
  status: { req: { target: Target }; res: Watch | PipelineWatch | null };
  watch: { req: { target: Target }; res: AddResult };
  unwatch: { req: { key: string }; res: void };
  promote: { req: { key: string }; res: boolean };
  readFeed: { req: { ids?: string[] }; res: void };
  isExpectingToken: { req: { provider: ProviderId }; res: boolean };
  signInToken: { req: { provider: ProviderId; token: string }; res: Me };
  setUiCollapsed: { req: { collapsed: boolean }; res: void };

  mutePipeline: { req: { key: string; muted: boolean }; res: void };
  patchWatch: { req: { key: string; patch: WatchPatch }; res: void };
  tick: { req: Record<never, never>; res: void };
  signInGitLabOAuth: { req: Record<never, never>; res: Me };
  githubDeviceStart: { req: Record<never, never>; res: DeviceFlowStart };
  githubDevicePoll: { req: { deviceCode: string }; res: DevicePollResponse };
  signOut: { req: { provider: ProviderId }; res: void };
  expectToken: { req: { provider: ProviderId }; res: boolean };
  updateSettings: { req: { patch: Partial<Omit<Settings, 'providers'>> }; res: Settings };
  updateProviderSettings: { req: { provider: ProviderId; patch: Partial<ProviderSettings> }; res: Settings };
  syncContentScripts: { req: Record<never, never>; res: void };
  detectTargetBranches: { req: { providers?: ProviderId[] }; res: TargetBranchStats };
  saveRule: { req: { rule: Rule }; res: Rule[] };
  deleteRule: { req: { id: string }; res: Rule[] };
  saveRepo: { req: { repo: RepoConfig }; res: Record<string, RepoConfig> };
  deleteRepo: { req: { key: string }; res: Record<string, RepoConfig> };
  getHistory: { req: { limit?: number }; res: { mrs: Watch[]; pipelines: PipelineWatch[] } };
  testToast: { req: Record<never, never>; res: void };
}

export type MessageType = keyof MessageMap;

export type RequestMessage<K extends MessageType = MessageType> = {
  [T in K]: { type: T } & MessageMap[T]['req'];
}[K];

export type ResponseEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };

export const CONTENT_ALLOWED_MESSAGES: ReadonlySet<MessageType> = new Set<MessageType>([
  'status',
  'watch',
  'unwatch',
  'promote',
  'readFeed',
  'isExpectingToken',
  'signInToken',
  'setUiCollapsed',
]);
