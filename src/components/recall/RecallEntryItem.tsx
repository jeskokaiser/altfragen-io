import type { ReactNode } from 'react';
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
}: {
  roomId: string;
  entry: OwnRecallEntry;
  confirmLabel: string;
  votesOnCard: number;
  isOpen: boolean;
}) {
  const write = useRecallWrite(roomId, (change: () => Promise<void>) => change());
  const run = (change: () => Promise<void>) => {
    if (write.isPending) return;
    write.mutate(change, {
      onError: (error) =>
        toast.error(recallErrorText(error, 'Dieser Text wurde gerade zurückgenommen.')),
    });
  };

  // Taking it back empties a text that nobody else stands behind.
  const isOnlyMine =
    entry.isAuthor &&
    entry.isConfirmed &&
    entry.confirmedBy === 1 &&
    entry.votes === Number(entry.isVotedFor);

  return (
    <li className={cn('space-y-3 p-4 transition-opacity', write.isPending && 'opacity-60')}>
      <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{entry.body}</p>
      <div className="flex flex-wrap items-center gap-2">
        {isOnlyMine ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => run(() => confirmRecallEntry(entry.id, false))}
          >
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
          isOnlyMine ? 'Von dir eingetragen, noch nicht bestätigt' : remembered(entry),
          entry.votes > 0 && `${entry.votes} von ${votesOnCard} halten das für richtig`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </li>
  );
}
