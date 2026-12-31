import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

const { storage } = vi.hoisted(() => ({
  storage: { upload: vi.fn(), download: vi.fn(), remove: vi.fn() },
}));
vi.mock('@/integrations/supabase/client', async () => ({
  supabase: Object.assign((await import('@/test/supabaseDouble')).supabaseDouble, {
    storage: { from: (bucket: string) => (bucket === 'exam-images' ? storage : undefined) },
  }),
}));

import {
  loadRecallImage,
  removeLeftRecallImages,
  removeRecallImages,
  sendRecallImage,
  showRecallImage,
} from './recallImages';

beforeEach(() => {
  resetSupabaseDouble();
  vi.resetAllMocks();
  storage.remove.mockResolvedValue({ data: [], error: null });
});

const image = { id: 'i1', cardId: 'c1', kind: 'solution_image' } as const;
const file = new Blob(['Bild'], { type: 'image/jpeg' });

describe('showRecallImage', () => {
  it('says whether the image is shown', async () => {
    queueResponse('add_recall_image', { data: false, error: null });
    queueResponse('add_recall_image', { data: true, error: null });
    expect([await showRecallImage(image), await showRecallImage(image)]).toEqual([false, true]);
    expect(queriesFor('add_recall_image')[0].ops[0].args[0]).toEqual({
      p_id: 'i1',
      p_card_id: 'c1',
      p_kind: 'solution_image',
    });
  });

  it('fails when it is refused, or when something in between has answered', async () => {
    queueResponse('add_recall_image', { data: null, error: { code: '22023' } });
    await expect(showRecallImage(image)).rejects.toMatchObject({ code: '22023' });
    queueResponse('add_recall_image', { data: '<html>', error: null });
    await expect(showRecallImage(image)).rejects.toThrow('not the reply');
  });
});

describe('sendRecallImage', () => {
  it('sends the file under the name of its entry, and never over another one', async () => {
    storage.upload.mockResolvedValue({ data: {}, error: null });
    expect(await sendRecallImage('i1', file)).toBe(true);
    // Not kept by the browser, and without `upsert`.
    expect(storage.upload).toHaveBeenCalledWith('recall-i1', file, {
      contentType: 'image/jpeg',
      cacheControl: '0',
    });
  });

  it('says so when there is no answer for a minute', async () => {
    vi.useFakeTimers();
    storage.upload.mockReturnValue(new Promise(() => undefined));
    const isAnswered = sendRecallImage('i1', file);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await isAnswered).toBe(false);
    vi.useRealTimers();
  });

  it('takes a file that is there already for sent, and nothing else', async () => {
    storage.upload.mockResolvedValue({ data: null, error: { statusCode: '409' } });
    expect(await sendRecallImage('i1', file)).toBe(true);
    storage.upload.mockResolvedValue({ data: null, error: { statusCode: '403' } });
    await expect(sendRecallImage('i1', file)).rejects.toMatchObject({ statusCode: '403' });
  });
});

describe('loadRecallImage', () => {
  it('returns the file, or fails', async () => {
    storage.download.mockResolvedValueOnce({ data: file, error: null });
    expect(await loadRecallImage('recall-i1')).toBe(file);
    expect(storage.download).toHaveBeenCalledWith('recall-i1');
    storage.download.mockResolvedValueOnce({ data: null, error: new Error('weg') });
    await expect(loadRecallImage('recall-i1')).rejects.toThrow('weg');
  });
});

describe('removeRecallImages', () => {
  it('fails when the storage does', async () => {
    storage.remove.mockResolvedValue({ data: null, error: new Error('weg') });
    await expect(removeRecallImages(['i1'])).rejects.toThrow('weg');
  });
});

describe('removeLeftRecallImages', () => {
  beforeEach(() => vi.useFakeTimers({ now: Date.parse('2027-02-15T12:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  const row = (entry_id: string, created_at: string, updated_at = created_at) => ({
    entry_id,
    recall_entries: { created_at, updated_at },
  });

  it('deletes what was taken back, and what was sent long ago and never shown', async () => {
    queueResponse('recall_confirmations', {
      data: [
        row('taken-back', '2027-02-15T11:59:00Z', '2027-02-15T11:59:30Z'),
        row('never-shown', '2027-02-15T10:59:00Z'),
        row('on-its-way', '2027-02-15T11:59:00Z'),
      ],
      error: null,
    });
    await removeLeftRecallImages('u1');
    expect(storage.remove).toHaveBeenCalledExactlyOnceWith([
      'recall-taken-back',
      'recall-never-shown',
    ]);
    const { ops } = queriesFor('recall_confirmations')[0];
    expect(ops.filter(({ method }) => method === 'eq' || method === 'in')).toEqual([
      { method: 'eq', args: ['user_id', 'u1'] },
      { method: 'eq', args: ['confirmed', false] },
      { method: 'in', args: ['recall_entries.kind', ['question_image', 'solution_image']] },
      { method: 'eq', args: ['recall_entries.confirmed_by', 0] },
    ]);
  });

  it('asks the storage for nothing when nothing is left', async () => {
    await removeLeftRecallImages('u1');
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
