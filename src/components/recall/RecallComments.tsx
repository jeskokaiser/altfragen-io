import { useId, useMemo, useRef, useState } from 'react';
import { EyeOff, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { RecallEntryForm } from '@/components/recall/RecallEntryForm';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useLeavingEntry } from '@/hooks/useLeavingEntry';
import { useRecallDraft, useRecallDrafts } from '@/hooks/useRecallDraft';
import { ONLY_ADMINS, recallErrorText, useRecallWrite } from '@/hooks/useRecallRoom';
import { cn } from '@/lib/utils';
import { addRecallComment, hideRecallComment, takeBackRecallComment } from '@/services/recallRooms';
import type { OwnRecallComment } from '@/types/RecallRoom';

const NOT_OWN = 'Das geht nur bei eigenen Kommentaren. Vielleicht bist du nicht mehr angemeldet.';

/** What one person says. Nobody learns who, so it says only whether it was the user. */
function CommentItem({
  roomId,
  cardId,
  comment: { id, body, isOwn },
  isAdmin,
  onLeaving,
}: {
  roomId: string;
  cardId: string;
  comment: OwnRecallComment;
  isAdmin: boolean;
  /** An admin has hidden it, or the user has deleted it. */
  onLeaving: (isHidden: boolean) => void;
}) {
  // An admin deletes an own one instead of hiding it.
  const remove = useRecallWrite({ roomId, cardId, untilShown: true }, () =>
    isOwn ? takeBackRecallComment(id) : hideRecallComment(id, true),
  );
  const click = async () => {
    if (remove.isPending) return;
    try {
      await remove.mutateAsync(undefined);
      onLeaving(!isOwn);
    } catch (error) {
      // Also when the user has gone on to another question.
      const failed = 'Dieser Kommentar lässt sich gerade nicht ändern.';
      toast.error(recallErrorText(error, failed, isOwn ? NOT_OWN : ONLY_ADMINS));
    }
  };

  return (
    <li className={cn('space-y-3 p-4 transition-opacity', remove.isPending && 'opacity-60')}>
      <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{body}</p>
      {(isOwn || isAdmin) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{isOwn && 'Von dir'}</p>
          {/* Taking back works in a closed room, too. */}
          <Button type="button" size="sm" variant={isOwn ? 'outline' : 'ghost'} onClick={click}>
            {isOwn ? <Trash2 aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
            {isOwn ? 'Löschen' : 'Ausblenden'}
          </Button>
        </div>
      )}
    </li>
  );
}

/** What people say about a card, to find out which answer is right, and the field for more. */
export function RecallComments({
  roomId,
  cardId,
  cardsHere,
  comments,
  isGone,
  isOpen,
  isAdmin,
}: {
  roomId: string;
  cardId: string;
  /** All cards that are together here, first the one that is open. */
  cardsHere: string[];
  /** Of all of them, oldest first. */
  comments: OwnRecallComment[];
  /** The question has no text left. Then there is nothing more to say about it. */
  isGone: boolean;
  isOpen: boolean;
  isAdmin: boolean;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { message, setMessage, isLeaving, leave } = useLeavingEntry(
    // As long as one is there it has not been read again yet: nobody else keeps it.
    useMemo(() => comments.map(({ id }) => ({ id, isConfirmed: true })), [comments]),
    headingRef,
    'Ausgeblendet. Unter „Alle Fragen“ ganz unten lässt sich der Kommentar wieder einblenden.',
  );
  const add = useRecallWrite({ roomId, cardId }, addRecallComment);
  // What one has begun on a card that is together with this one now: maybe no link leads
  // there any more. Only at first sight, or the field would change while somebody types.
  const placeOn = (id: string) => `${roomId}/${id}/comment`;
  const begun = useRecallDrafts(cardsHere.map(placeOn));
  const [formCard, setFormCard] = useState(
    () => cardsHere.find((id) => begun.has(placeOn(id))) ?? cardId,
  );
  const place = placeOn(formCard);
  const { draft, change } = useRecallDraft(place);

  const submit = async (body: string) => {
    setMessage('');
    // Sent again it must stay the same comment, because maybe only the reply got lost.
    const { id } = draft.sentAs?.text === body ? draft.sentAs : { id: crypto.randomUUID() };
    change({ sentAs: { id, text: body } });
    await add.mutateAsync({ id, cardId: formCard, body });
    setMessage(
      cardsHere.includes(formCard)
        ? 'Kommentar gesendet.'
        : 'Gesendet bei der Frage, für die du den Kommentar begonnen hattest.',
    );
  };

  const formRef = useRef<HTMLDivElement>(null);
  const afterStoring = () => {
    if (formCard === cardId) return;
    // The next comment is for the card that is open again, and that has a field of its own.
    if (formRef.current?.contains(document.activeElement)) headingRef.current?.focus();
    setFormCard(cardId);
  };

  // As with the texts: nothing there and nothing to do in a closed room.
  const showsForm = !isGone && (isOpen || draft.text !== '');
  if (comments.length === 0 && !showsForm && !isLeaving && !message) return null;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold focus-visible:ring-0 focus-visible:ring-offset-0"
      >
        Kommentare
      </h2>
      {comments.length > 0 && (
        <Card>
          <ul className="divide-y">
            {comments.map((comment) => (
              <CommentItem
                key={comment.id}
                roomId={roomId}
                cardId={cardId}
                comment={comment}
                isAdmin={isAdmin}
                onLeaving={(isHidden) => {
                  leave(comment.id, isHidden);
                  // It is still in the field when the reply got lost. With the same id it would
                  // stay deleted, however often it is sent.
                  if (draft.sentAs?.id === comment.id) change({ sentAs: undefined });
                }}
              />
            ))}
          </ul>
        </Card>
      )}
      {showsForm && (
        <div ref={formRef}>
          <RecallEntryForm
            // Another card is another field.
            key={place}
            place={place}
            label="Kommentar schreiben"
            hint="Zum Beispiel, warum du eine Antwort für richtig hältst. Nenne sie in Worten statt „B“: Buchstaben bekommen die Antworten erst später."
            submitLabel="Kommentar senden"
            maxLength={1000}
            invalid="Ein Kommentar braucht mindestens ein Wort. Mehr als 20 zu einer Frage und 300 im ganzen Raum kann eine Person nicht schreiben."
            field="text"
            isOpen={isOpen}
            onSubmit={submit}
            onStored={afterStoring}
          />
        </div>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {message}
      </p>
    </section>
  );
}
