import { describe, expect, it } from 'vitest';
import { authPath, isRoomPath, readReturnPath } from './returnPath';

const ROOM = '/recall/9b2c1a4e-0000-4000-8000-000000000001';

describe('authPath', () => {
  it('stays as it was without a room', () => {
    expect(authPath(null)).toBe('/auth');
    expect(authPath('/settings')).toBe('/auth');
    expect(authPath(null, { type: 'recovery' })).toBe('/auth?type=recovery');
  });

  it('hands the room and one question of it on, next to what the page needs', () => {
    for (const path of [ROOM, `${ROOM}/`, `${ROOM}/c1`]) {
      const { search } = new URL(authPath(path, { verification: 'pending' }), 'https://x.test');
      expect(new URLSearchParams(search).get('verification')).toBe('pending');
      expect(readReturnPath(search)).toBe(path);
    }
  });
});

describe('readReturnPath', () => {
  it('is null when there is none', () => {
    expect(readReturnPath('')).toBeNull();
    expect(readReturnPath('?mode=signup')).toBeNull();
  });

  it.each([
    'https://evil.example/recall/r1',
    '//evil.example/recall/r1',
    '/\\evil.example',
    'javascript:alert(1)',
    '/recall/../settings',
    '/recall//evil.example',
    '/recall/r1//evil.example',
    '/recall/r1/c1/more',
    '/recall/r1?next=//evil.example',
    '/recall/r1\n',
    '/recall/',
    '/subscription',
  ])('does not follow %j', (path) => {
    expect(readReturnPath(`?next=${encodeURIComponent(path)}`)).toBeNull();
    expect(isRoomPath(path)).toBe(false);
  });
});
