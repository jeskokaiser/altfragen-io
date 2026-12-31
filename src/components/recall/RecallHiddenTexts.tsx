import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { RecallImage } from '@/components/recall/RecallImage';
import {
  ONLY_ADMINS,
  recallErrorText,
  useHiddenRecallTexts,
  useRecallWrite,
} from '@/hooks/useRecallRoom';
import { cn } from '@/lib/utils';
import { hideRecallComment, hideRecallEntry } from '@/services/recallRooms';
import type { HiddenRecallText, RecallEntry } from '@/types/RecallRoom';
import { cardTitle, isRecallImage } from '@/utils/recallCards';

const KIND = {
  topic: 'Stichwort',
  question: 'Fragetext',
  answer: 'Antwort',
  number: 'Nummer',
  question_image: 'Bild',
  solution_image: 'Bild',
  comment: 'Kommentar',
} satisfies Record<HiddenRecallText['kind'], string>;

function HiddenText({
  roomId,
  text,
  title,
  onShown,
}: {
  roomId: string;
  text: HiddenRecallText;
  /** What its question is called. A question with nothing else on it has no name. */
  title: string | null;
  onShown: () => void;
}) {
  const show = useRecallWrite({ roomId, cardId: text.cardId, untilShown: true }, () =>
    text.kind === 'comment' ? hideRecallComment(text.id, false) : hideRecallEntry(text.id, false),
  );
  const showAgain = async () => {
    if (show.isPending) return;
    try {
      await show.mutateAsync(undefined);
      onShown();
    } catch (error) {
      toast.error(recallErrorText(error, 'Das lässt sich nicht wieder einblenden.', ONLY_ADMINS));
    }
  };

  return (
    <li className={cn('space-y-3 p-4 transition-opacity', show.isPending && 'opacity-60')}>
      <div className="space-y-1">
        <p className="line-clamp-2 break-words text-sm text-muted-foreground">
          {KIND[text.kind]}
          {title && ` zu „${title}“`}
        </p>
        {isRecallImage(text.kind) ? (
          <RecallImage kind={text.kind} name={text.body} />
        ) : (
          <p className="whitespace-pre-wrap break-words">{text.body}</p>
        )}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={showAgain}>
        Wieder einblenden
      </Button>
    </li>
  );
}

/** What an admin has hidden in this room, to look at and to show again. */
export function RecallHiddenTexts({
  roomId,
  entries,
}: {
  roomId: string;
  /** All texts of the room, which name the questions. */
  entries: RecallEntry[];
}) {
  const { data: texts, isError } = useHiddenRecallTexts(roomId);
  const [shown, setShown] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Once for each click, when the text has left the list. Not when a poll changes it.
  useEffect(() => {
    if (!shown || texts?.some(({ id }) => id === shown)) return;
    setShown(null);
    setMessage('Wieder eingeblendet.');
    // The button is gone, and the focus with it.
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [shown, texts]);

  const hasFailed = !texts && isError;
  if (!texts?.length && !hasFailed && !shown && !message) return null;

  const titleOf = (cardId: string) => {
    // A comment knows only the card it was written on.
    const shownOn = entries.find((entry) => entry.cardId === cardId)?.shownOn ?? cardId;
    const onCard = entries.filter((entry) => entry.shownOn === shownOn);
    return onCard.length > 0 ? cardTitle(onCard) : null;
  };

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold focus-visible:ring-0 focus-visible:ring-offset-0"
        >
          Ausgeblendet
          {texts && (
            <span className="tabular-nums text-muted-foreground">{` (${texts.length})`}</span>
          )}
        </h2>
        <p className="text-sm text-muted-foreground">
          {hasFailed ? 'Lassen sich gerade nicht laden.' : 'Das sehen nur Admins.'}
        </p>
      </div>
      {texts && texts.length > 0 && (
        <Card>
          <ul className="divide-y">
            {texts.map((text) => (
              <HiddenText
                key={text.id}
                roomId={roomId}
                text={text}
                title={titleOf(text.cardId)}
                onShown={() => {
                  // Emptied first: the same words twice would not be read out again.
                  setMessage('');
                  setShown(text.id);
                }}
              />
            ))}
          </ul>
        </Card>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {message}
      </p>
    </section>
  );
}
