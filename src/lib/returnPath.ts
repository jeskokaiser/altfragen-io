/**
 * Where somebody goes on after logging in, signing up or setting a new password: to the
 * exam room whose link they followed. Only these links are handed around, everybody else
 * lands on the dashboard.
 *
 * It travels in the address and not in the browser's storage, because the link in a mail
 * often opens in another browser. So anybody can write into it, and nothing is followed
 * but the address of a room.
 */
const PARAM = 'next';
const ROOM = /^\/recall\/[\w-]+(?:\/[\w-]+)?\/?$/;

export const isRoomPath = (pathname: string) => ROOM.test(pathname);

export const readReturnPath = (search: string): string | null => {
  const path = new URLSearchParams(search).get(PARAM);
  return path && isRoomPath(path) ? path : null;
};

/** The login page, `query` as it needs it, so that it leads on to `returnPath`. */
export const authPath = (returnPath: string | null, query: Record<string, string> = {}) => {
  const params = new URLSearchParams(query);
  if (returnPath && isRoomPath(returnPath)) params.set(PARAM, returnPath);
  const search = params.toString();
  return search ? `/auth?${search}` : '/auth';
};
