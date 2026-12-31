import { useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingState } from '@/components/ds/States';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  recallErrorText,
  useRecallEntries,
  useRecallWrite,
  type RecallLive,
} from '@/hooks/useRecallRoom';
import { useSteadyOrder } from '@/hooks/useSteadyOrder';
import { mergeRecallCards } from '@/services/recallRooms';
import { otherRecallCards, type OtherRecallCard } from '@/utils/similarRecallCards';

/** So many questions one looks through without searching. */
const FEW = 5;

const says = ({ title, question, answers, number }: OtherRecallCard, search: string) =>
  [title, question, number, ...answers].join('\n').toLowerCase().includes(search);

function OtherCards({
  cards,
  chosen,
  onChoose,
}: {
  cards: OtherRecallCard[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const id = useId();
  if (cards.length === 0) {
    return <p className="text-sm text-muted-foreground">Keine andere Frage gefunden.</p>;
  }
  return (
    <RadioGroup
      aria-label="Andere Fragen"
      value={chosen}
      onValueChange={onChoose}
      className="gap-0 divide-y rounded-md border"
    >
      {cards.map((card) => (
        <label
          key={card.id}
          htmlFor={`${id}-${card.id}`}
          className="flex min-h-12 cursor-pointer items-start gap-3 p-3 transition-colors hover:bg-muted has-[[data-state=checked]]:bg-muted"
        >
          <RadioGroupItem id={`${id}-${card.id}`} value={card.id} className="mt-1 shrink-0" />
          <span className="min-w-0 flex-1 space-y-1 text-sm">
            <span className="line-clamp-2 break-words text-base font-semibold">{card.title}</span>
            {(card.isMaybeDouble || card.number) && (
              <span className="flex flex-wrap gap-1.5">
                {card.isMaybeDouble && <Badge variant="info">Vielleicht doppelt</Badge>}
                {card.number && <Badge variant="secondary">Nr. {card.number}</Badge>}
              </span>
            )}
            {card.question && (
              <span className="line-clamp-3 break-words text-muted-foreground">
                {card.question}
              </span>
            )}
            {card.answers.length > 0 && (
              <span className="line-clamp-2 break-words text-muted-foreground">
                {card.answers.join(' · ')}
              </span>
            )}
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

interface Question {
  roomId: string;
  cardId: string;
  /** The card that shows the texts of this one, see `RecallEntry`. */
  shownOn: string;
  /** How many cards are together here already. */
  size: number;
  title: string;
  live: RecallLive;
}

/** What is in the dialog. It is gone with it, so it always begins empty. */
function ChooseOther({
  roomId,
  cardId,
  shownOn,
  size,
  title,
  live,
  onClose,
}: Question & { onClose: (hasMerged: boolean) => void }) {
  const [chosen, setChosen] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const viewRef = useRef<HTMLDivElement>(null);
  const searchId = useId();
  const merge = useRecallWrite({ roomId, cardId, untilShown: true }, mergeRecallCards);

  // Not before somebody asks for it: these are all texts of the room.
  const { entries, isError, refetch } = useRecallEntries(roomId, live);
  const likeliestFirst = useMemo(
    () => (entries ? otherRecallCards(entries, shownOn) : []),
    [entries, shownOn],
  );
  const { sorted: others } = useSteadyOrder(likeliestFirst, ({ id }) => [id]);
  const found = others.filter((card) => says(card, search.trim().toLowerCase()));
  // Only one that is on the screen: it can be gone, or not be what is searched for.
  const other = found.find(({ id }) => id === chosen);

  const putTogether = async () => {
    if (!other || merge.isPending) return;
    setError('');
    try {
      await merge.mutateAsync(
        // This one keeps its place, unless the other one has more cards: put here, those
        // could not be taken off alone.
        other.size > size
          ? { cardId: shownOn, intoCardId: other.id }
          : { cardId: other.id, intoCardId: shownOn },
      );
      // Not if they have closed it meanwhile and do something else.
      if (viewRef.current) onClose(true);
    } catch (failure) {
      const text = recallErrorText(
        failure,
        'Diese beiden lassen sich nicht zusammenlegen: Zusammen wären es zu viele Texte oder mehr als zehn Fragen.',
      );
      if (viewRef.current) setError(text);
      else toast.error(text);
    }
  };

  return (
    <div ref={viewRef} className="flex min-h-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Welche Frage ist dieselbe?</DialogTitle>
        <DialogDescription className="line-clamp-4 break-words">
          Es geht nichts verloren, und jeder kann beide wieder trennen. Hier steht: „{title}“
        </DialogDescription>
      </DialogHeader>
      {others.length > FEW && (
        <div>
          <Label htmlFor={searchId} className="sr-only">
            Frage suchen
          </Label>
          <Input
            id={searchId}
            type="search"
            placeholder="Frage suchen"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      )}
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {entries ? (
          <OtherCards cards={found} chosen={chosen} onChoose={setChosen} />
        ) : isError ? (
          <ErrorState onRetry={() => void refetch()} />
        ) : (
          <LoadingState className="min-h-32" />
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger-strong">
          {error}
        </p>
      )}
      <DialogFooter className="flex-row justify-end gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={() => onClose(false)}>
          Abbrechen
        </Button>
        {/* Not disabled while it works, or the focus would be lost. */}
        <Button type="button" disabled={!other} onClick={putTogether}>
          {merge.isPending ? 'Wird zusammengelegt …' : 'Zusammenlegen'}
        </Button>
      </DialogFooter>
    </div>
  );
}

/**
 * Looks for the other question and puts it together with this one. One for the whole page:
 * the button that has opened it can go away with what it says.
 */
export function MergeRecallCards({
  isOpen,
  onClose,
  onClosed,
  ...question
}: Question & {
  isOpen: boolean;
  onClose: () => void;
  /** It is gone. Has to take the focus. */
  onClosed: (hasMerged: boolean) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const hasMerged = useRef(false);
  return (
    <Dialog open={isOpen} onOpenChange={(willOpen) => !willOpen && onClose()}>
      <DialogContent
        ref={contentRef}
        className="flex max-h-[90dvh] flex-col"
        onOpenAutoFocus={(event) => {
          // Not the search field: the keyboard of a phone would cover the questions.
          event.preventDefault();
          hasMerged.current = false;
          contentRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed(hasMerged.current);
        }}
      >
        <ChooseOther
          {...question}
          onClose={(areTogether) => {
            hasMerged.current = areTogether;
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
