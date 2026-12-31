import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { recallErrorText, useRecallWrite } from '@/hooks/useRecallRoom';
import { cn } from '@/lib/utils';
import { splitRecallCard } from '@/services/recallRooms';

/** The questions that have been put to this one, to take them off again, and a way to add one. */
export function RecallTogether({
  roomId,
  cardId,
  putHere,
  onSplit,
  mergeButton,
}: {
  roomId: string;
  cardId: string;
  putHere: { id: string; title: string }[];
  onSplit: () => void;
  mergeButton: ReactNode;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const split = useRecallWrite({ roomId, cardId, untilShown: true }, splitRecallCard);

  const takeOff = async (id: string) => {
    if (split.isPending) return;
    // Emptied first: the same words twice would not be read out again.
    setMessage('');
    onSplit();
    try {
      await split.mutateAsync(id);
      setLeaving(id);
    } catch (error) {
      toast.error(recallErrorText(error, 'Diese Fragen lassen sich gerade nicht trennen.'));
    }
  };

  // Not before the page has read again that it is gone.
  useEffect(() => {
    if (!leaving || putHere.some(({ id }) => id === leaving)) return;
    setLeaving(null);
    setMessage('Getrennt. Unter „Alle Fragen“ stehen sie wieder einzeln.');
    // The button is gone, and the focus with it.
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [leaving, putHere]);

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold focus-visible:ring-0 focus-visible:ring-offset-0"
      >
        Doppelte Fragen
      </h2>
      <p className="text-sm text-muted-foreground">
        {putHere.length > 0
          ? 'Hier steht mit dabei, was zu diesen Fragen eingetragen wurde. Gehört eine nicht hierher, trenne sie wieder ab.'
          : 'Steht dieselbe Frage noch einmal da? Dann lege beide zusammen.'}
      </p>
      {putHere.length > 0 && (
        <Card>
          <ul className="divide-y">
            {putHere.map(({ id, title }) => (
              <li
                key={id}
                className={cn(
                  'flex items-center justify-between gap-3 p-4 transition-opacity',
                  split.isPending && split.variables === id && 'opacity-60',
                )}
              >
                <span className="line-clamp-2 min-w-0 break-words">{title}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => takeOff(id)}>
                  Trennen
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {mergeButton}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {message}
      </p>
    </section>
  );
}
