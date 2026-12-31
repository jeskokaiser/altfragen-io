import { useId, useRef } from 'react';
import { RecallEntryItem } from '@/components/recall/RecallEntryItem';
import { RecallImageForm } from '@/components/recall/RecallImageForm';
import { Card } from '@/components/ui/card';
import { useLeavingEntry } from '@/hooks/useLeavingEntry';
import { useCardWithImage, useRecallDraft } from '@/hooks/useRecallDraft';
import { useSteadyOrder } from '@/hooks/useSteadyOrder';
import type { ShownRecallText } from '@/types/RecallRoom';
import { mostConfirmed, RECALL_IMAGE_KINDS } from '@/utils/recallCards';

/** The images on a card, those for the question first, and a way to add one. */
export function RecallImages({
  roomId,
  cardId,
  cardsHere,
  entries,
  mayBeQuestion,
  isOpen,
  isAdmin,
}: {
  roomId: string;
  cardId: string;
  /** All cards that are together here, first the one that is open. */
  cardsHere: string[];
  /** Everything on the card, oldest first. */
  entries: ShownRecallText[];
  /** Whether there is a question made of the card, or the page does not know. */
  mayBeQuestion: boolean;
  isOpen: boolean;
  isAdmin: boolean;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { message, setMessage, isLeaving, leave } = useLeavingEntry(
    entries,
    headingRef,
    `Ausgeblendet. Unter „Alle Fragen“ ganz unten lässt sich das Bild wieder einblenden.${
      mayBeQuestion ? ' An einer Frage, die daraus schon geworden ist, kann es noch hängen.' : ''
    }`,
  );
  const formCard = useCardWithImage(roomId, cardsHere);
  const place = `${roomId}/${formCard}/image`;
  const isPicked = useRecallDraft(place).draft.image !== undefined;
  const { sorted: images, placeOf } = useSteadyOrder(
    RECALL_IMAGE_KINDS.flatMap((kind) => mostConfirmed(entries, kind)),
    ({ ids }) => ids,
  );

  // As with the texts: nothing there and nothing to do in a closed room.
  if (images.length === 0 && !isOpen && !isPicked && !isLeaving && !message) return null;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold focus-visible:ring-0 focus-visible:ring-offset-0"
      >
        Bilder
      </h2>
      {images.length > 0 && (
        <Card>
          <ul className="divide-y">
            {images.map((image) => (
              <RecallEntryItem
                key={placeOf(image)}
                roomId={roomId}
                cardId={cardId}
                entry={image}
                confirmLabel="Passt dazu"
                votesOnCard={0}
                isOpen={isOpen}
                isAdmin={isAdmin}
                onLeaving={(isHidden) => leave(image.id, isHidden)}
              />
            ))}
          </ul>
        </Card>
      )}
      {(isOpen || isPicked) && (
        <RecallImageForm
          // Another card is another form.
          key={place}
          roomId={roomId}
          cardId={formCard}
          place={place}
          isOpen={isOpen}
          focusAfter={headingRef}
          onPicked={() => setMessage('')}
          onStored={() => setMessage('Bild hinzugefügt.')}
        />
      )}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {message}
      </p>
    </section>
  );
}
