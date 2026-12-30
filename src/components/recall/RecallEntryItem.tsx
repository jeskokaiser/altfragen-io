import { useRef, type ReactNode } from 'react';
import { Check, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { recallErrorText, useRecallWrite } from '@/hooks/useRecallRoom';
import { cn } from '@/lib/utils';
import { confirmRecallEntry, voteRecallEntry } from '@/services/recallRooms';
import type { OwnRecallEntry } from '@/types/RecallRoom';

/** The one who typed it counts as well, so it does not say "confirmed". */
const remembered = ({ confirmedBy }: OwnRecallEntry) =>
  confirmedBy === 1 ? '1 Person erinnert sich so' : `${confirmedBy} Personen erinnern sich so`;

const ownOnly = ({ isAuthor }: OwnRecallEntry) =>
  isAuthor ? 'Von dir eingetragen, noch nicht bestätigt' : 'Nur du erinnerst dich noch so';

function ToggleButton({
  pressed,
  disabled,
  onClick,
  children,
}: {
  pressed: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(pressed && 'border-primary bg-primary-subtle text-primary-strong')}
    >
      {pressed && <Check aria-hidden="true" />}
      {children}
    </Button>
  );
}

/** One text with what others say about it, and what one can do with it. */
export function RecallEntryItem({
  roomId,
  entry,
  confirmLabel,
  votesOnCard,
  isOpen,
  onDeleted,
}: {
  roomId: string;
  entry: OwnRecallEntry;
  confirmLabel: string;
  votesOnCard: number;
  isOpen: boolean;
  /** `hadFocus`: it was here and would be nowhere now. */
  onDeleted: (hadFocus: boolean) => void;
}) {
  const itemRef = useRef<HTMLLIElement>(null);
  const write = useRecallWrite(
    { roomId, cardId: entry.cardId, untilShown: true },
    (change: () => Promise<void>) => change(),
  );
  /** Says whether it was stored. */
  const run = async (change: () => Promise<void>) => {
    if (write.isPending) return false;
    try {
      await write.mutateAsync(change);
      return true;
    } catch (error) {
      // Also when the user has gone on to another question.
      toast.error(recallErrorText(error, 'Dieser Text wurde gerade zurückgenommen.'));
      return false;
    }
  };
  const remove = async () => {
    if (!(await run(() => confirmRecallEntry(entry.id, false)))) return;
    // The text may still be on the screen for a moment, or already gone.
    const { activeElement, body } = document;
    onDeleted(activeElement === body || !!itemRef.current?.contains(activeElement));
  };

  // Taking it back empties a text that nobody else stands behind, whoever wrote it.
  const isLastBehindIt =
    entry.isConfirmed && entry.confirmedBy === 1 && entry.votes === Number(entry.isVotedFor);

  return (
    <li
      ref={itemRef}
      className={cn('space-y-3 p-4 transition-opacity', write.isPending && 'opacity-60')}
    >
      <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{entry.body}</p>
      <div className="flex flex-wrap items-center gap-2">
        {isLastBehindIt ? (
          <Button type="button" size="sm" variant="outline" onClick={remove}>
            <Trash2 aria-hidden="true" />
            Löschen
          </Button>
        ) : (
          <ToggleButton
            pressed={entry.isConfirmed}
            // Taking back works in a closed room, too.
            disabled={!isOpen && !entry.isConfirmed}
            onClick={() => run(() => confirmRecallEntry(entry.id, !entry.isConfirmed))}
          >
            {confirmLabel}
          </ToggleButton>
        )}
        {entry.kind === 'answer' && (
          <ToggleButton
            pressed={entry.isVotedFor}
            disabled={!isOpen && !entry.isVotedFor}
            onClick={() => run(() => voteRecallEntry(entry.id, !entry.isVotedFor))}
          >
            Halte ich für richtig
          </ToggleButton>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {[
          isLastBehindIt ? ownOnly(entry) : remembered(entry),
          entry.votes > 0 && `${entry.votes} von ${votesOnCard} halten das für richtig`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </li>
  );
}
