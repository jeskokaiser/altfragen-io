import { expect, it, vi } from 'vitest';
import { reportError } from '@/lib/errorReporting';
import { ErrorBoundary } from './ErrorBoundary';

vi.mock('@/lib/errorReporting', () => ({ reportError: vi.fn() }));

it('reports what it catches, since React no longer does', () => {
  const error = new Error('boom');
  new ErrorBoundary({ pathname: '/', fallback: null, children: null }).componentDidCatch(error);

  expect(reportError).toHaveBeenCalledWith(error, 'render');
});
