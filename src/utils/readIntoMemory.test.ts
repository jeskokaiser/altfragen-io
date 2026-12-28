import { expect, it } from 'vitest';
import { readIntoMemory } from './readIntoMemory';

it('returns a new file with the same content, name and type', async () => {
  const picked = new File(['%PDF-1.4'], 'klausur.pdf', { type: 'application/pdf' });
  const copy = await readIntoMemory(picked);

  expect(copy).not.toBe(picked);
  expect(await copy.text()).toBe('%PDF-1.4');
  expect(copy.name).toBe('klausur.pdf');
  expect(copy.type).toBe('application/pdf');
});
