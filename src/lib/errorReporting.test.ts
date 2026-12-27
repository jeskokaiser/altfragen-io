import { describe, expect, it } from 'vitest';
import type { ErrorEvent } from '@sentry/browser';
import { cleanEvent } from './errorReporting';

const event = (value: string, filename?: string): ErrorEvent => ({
  type: undefined,
  exception: { values: [{ type: 'Error', value, stacktrace: { frames: [{ filename }] } }] },
  extra: { __serialized__: { details: 'Key (email)=(a@uni.de) already exists.' } },
  request: {
    url: 'https://altfragen.io/auth?email=a@uni.de#access_token=secret',
    headers: { 'User-Agent': 'Firefox', Referer: 'https://altfragen.io/?email=a@uni.de' },
  },
});

describe('cleanEvent', () => {
  it('keeps page and browser, but no token, address or attached object', () => {
    const cleaned = cleanEvent(event('boom', 'https://altfragen.io/auth#access_token=secret'), {
      originalException: new Error('boom'),
    });

    expect(cleaned?.request).toEqual({
      url: 'https://altfragen.io/auth',
      headers: { 'User-Agent': 'Firefox' },
    });
    expect(cleaned?.exception?.values?.[0].value).toBe('boom');
    expect(JSON.stringify(cleaned)).not.toMatch(/secret|a@uni\.de/);
  });

  it('names a Supabase error by its message', () => {
    const cleaned = cleanEvent(event('Object captured as exception with keys: code, details'), {
      originalException: { code: '57014', message: 'canceling statement due to timeout' },
    });

    expect(cleaned?.exception?.values).toEqual([
      { type: 'Error', value: 'canceling statement due to timeout' },
    ]);
  });

  it('drops lost connections, thrown or returned by Supabase', () => {
    expect(
      cleanEvent(event('Load failed'), { originalException: new TypeError('Load failed') }),
    ).toBeNull();
    expect(
      cleanEvent(event('Object captured'), {
        originalException: { message: 'TypeError: Failed to fetch' },
      }),
    ).toBeNull();
  });
});
