import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { RecallEntry } from '@/types/RecallRoom';
import { similarCardFinder } from '@/utils/similarRecallCards';

/**
 * Questions that are there already and could be the one somebody is typing a keyword for.
 * Only an offer: whoever means another one creates it all the same. What is typed stays,
 * because the question can turn out to be another one, or be gone by now. See
 * `NextRecallQuestion`.
 */
export function SimilarRecallCards({
  roomId,
  entries,
  text,
  onOpen,
}: {
  roomId: string;
  /** All texts of the room. */
  entries: RecallEntry[];
  text: string;
  onOpen: (cardId: string) => void;
}) {
  const find = useMemo(() => similarCardFinder(entries), [entries]);
  const cards = find(text);

  return (
    // Empty it takes no room in the form.
    <div className="!mt-0">
      {/* Always there: a screen reader says only what changes in it. */}
      <p role="status">
        {cards.length > 0 && (
          <span className="block pt-3 text-sm">
            <strong className="font-semibold">
              {cards.length === 1 ? 'Meinst du diese?' : 'Meinst du eine von diesen?'}
            </strong>{' '}
            Dann ergänze dort, was fehlt.
          </span>
        )}
      </p>
      {cards.length > 0 && (
        <ul aria-label="Ähnliche Fragen" className="mb-3 mt-2 divide-y rounded-md border">
          {cards.map(({ id, title, question }) => (
            <li key={id}>
              <Link
                to={`/recall/${roomId}/${id}`}
                onClick={() => onOpen(id)}
                className="flex min-h-12 items-center gap-3 px-3 py-2 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 break-words font-semibold">{title}</p>
                  {question && (
                    <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                      {question}
                    </p>
                  )}
                </div>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
