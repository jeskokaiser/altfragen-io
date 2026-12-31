import { useState } from 'react';

/**
 * Sorts a list that others change while somebody is about to click on it: nobody shall hit
 * another item than they have read. What was there at first keeps its place, and what comes
 * later follows, in the order in which it came. An item can have several ids, and keeps the
 * place of whichever is known. `placeOf` is also its key: with another one its buttons would
 * lose the focus.
 */
export const useSteadyOrder = <Item>(items: Item[], idsOf: (item: Item) => string[]) => {
  const [places, setPlaces] = useState<ReadonlyMap<string, number>>(new Map());
  const now = new Map(places);
  const placeOf = (item: Item) =>
    Math.min(...idsOf(item).map((id) => now.get(id) ?? Number.POSITIVE_INFINITY));
  for (const item of items) {
    const known = placeOf(item);
    const place = Number.isFinite(known) ? known : now.size;
    for (const id of idsOf(item)) if (!now.has(id)) now.set(id, place);
  }
  if (now.size !== places.size) setPlaces(now);
  return { sorted: [...items].sort((a, b) => placeOf(a) - placeOf(b)), placeOf };
};
