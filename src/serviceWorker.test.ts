import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

type FetchListener = (event: { request: Request; respondWith: () => void }) => void;

const intercepts = (url: string, method: string) => {
  const listeners: Record<string, FetchListener> = {};
  const self = {
    location: { origin: 'https://altfragen.io' },
    addEventListener: (type: string, listener: FetchListener) => (listeners[type] = listener),
  };
  const pending = () => new Promise(() => {});
  new Function('self', 'fetch', readFileSync('public/service-worker.js', 'utf8'))(self, pending);

  const respondWith = vi.fn();
  listeners.fetch({ request: new Request(url, { method }), respondWith });
  return respondWith.mock.calls.length > 0;
};

it.each([
  ['https://altfragen.io/dashboard', 'GET', true],
  ['https://altfragen.io/dashboard', 'POST', false],
  ['https://api.altfragen.io/ocr-service/process', 'POST', false],
  ['https://altfragen.io.example.com/', 'GET', false],
])('%s %s is handled by the service worker: %s', (url, method, handled) => {
  expect(intercepts(url, method)).toBe(handled);
});
