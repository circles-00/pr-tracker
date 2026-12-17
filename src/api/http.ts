import { setAccountError } from '../platform/accounts';
import { PROVIDER_META, type ProviderId } from '../shared/providers';
import { auth } from './auth';

export class ProviderError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class AuthMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthMissingError';
  }
}

export type QueryValue = string | number | boolean | readonly string[] | undefined;
export type Query = Record<string, QueryValue>;

function tryParseJson(text: string): unknown {
  if (!text) return null;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function extractErrorMessage(data: unknown, fallbackText: string): string {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const details = Array.isArray(record.errors)
      ? (record.errors as unknown[])
          .map((e) => (e && typeof e === 'object' ? (e as { message?: unknown }).message : e))
          .filter((m): m is string => typeof m === 'string')
      : [];

    let message: string | undefined;
    if (typeof record.message === 'string') message = record.message;
    else if (record.message !== undefined) message = JSON.stringify(record.message);
    else if (typeof record.error === 'string') message = record.error;

    if (message) return details.length ? `${message} (${details.join('; ')})` : message;
    if (details.length) return details.join('; ');
  }

  return fallbackText.slice(0, 200) || 'Unknown error';
}

/** Authenticated JSON client shared by the GitLab and GitHub adapters. GETs are cached per instance. */
export abstract class ApiClient {
  private readonly cache = new Map<string, Promise<unknown>>();

  protected constructor(
    readonly provider: ProviderId,
    protected readonly apiBase: string,
  ) {}

  protected defaultHeaders(): Record<string, string> {
    return {};
  }

  protected url(path: string, query?: Query): string {
    const u = new URL(/^https?:\/\//.test(path) ? path : `${this.apiBase}${path}`);

    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) u.searchParams.append(k, item);
      } else {
        u.searchParams.set(k, String(v));
      }
    }

    return u.toString();
  }

  protected async request<T>(method: string, path: string, query?: Query, body?: unknown): Promise<T> {
    const url = this.url(path, query);
    const name = PROVIDER_META[this.provider].name;

    const send = async (forceRefresh: boolean): Promise<{ res: Response; canRefresh: boolean }> => {
      const creds = await auth.getHeaders(this.provider, forceRefresh);
      if (!creds) throw new AuthMissingError(`Not connected to ${name}`);

      const res = await fetch(url, {
        method,
        headers: {
          ...this.defaultHeaders(),
          ...creds.headers,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      return { res, canRefresh: creds.canRefresh };
    };

    let { res, canRefresh } = await send(false);

    if (res.status === 401 && canRefresh) {
      ({ res } = await send(true));
    }

    if (res.status === 401) {
      await setAccountError(this.provider, `${name} rejected the credentials. Reconnect to keep tracking.`);
      throw new AuthMissingError('Unauthorized');
    }

    const text = await res.text();
    const data = tryParseJson(text);

    if (!res.ok) {
      const shortPath = path.replace(/^https?:\/\/[^/]+/, '');
      throw new ProviderError(res.status, `${method} ${shortPath} → ${res.status}: ${extractErrorMessage(data, text)}`, data);
    }

    return data as T;
  }

  clearCache(): void {
    this.cache.clear();
  }

  get<T>(path: string, query?: Query): Promise<T> {
    const key = this.url(path, query);

    if (!this.cache.has(key)) {
      const promise = this.request<T>('GET', path, query);
      promise.catch(() => this.cache.delete(key));
      this.cache.set(key, promise);
    }

    return this.cache.get(key) as Promise<T>;
  }

  /** Caches an arbitrary request (e.g. a GraphQL POST) for the lifetime of this client. */
  protected memo<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) {
      const promise = load();
      promise.catch(() => this.cache.delete(key));
      this.cache.set(key, promise);
    }

    return this.cache.get(key) as Promise<T>;
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, undefined, body);
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', path, undefined, body);
  }
}

export function isStatus(err: unknown, ...statuses: number[]): err is ProviderError {
  return err instanceof ProviderError && statuses.includes(err.status);
}
