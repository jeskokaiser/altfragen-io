import type { ReactNode } from 'react';
import { Check, EyeOff, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { RecallImage } from '@/components/recall/RecallImage';
import { Button } from '@/components/ui/button';
import {
  ONLY_ADMINS,
  recallErrorText,
  useRecallWrite,
  useRemoveRecallImage,
} from '@/hooks/useRecallRoom';
import { cn } from '@/lib/utils';
import { confirmRecallEntry, hideRecallEntry, voteRecallEntry } from '@/services/recallRooms';
import type { OwnRecallEntry } from '@/types/RecallRoom';
import { isRecallImage } from '@/utils/recallCards';

/** The one who typed it counts as well, so it does not say "confirmed". */
const remembered = (confirmedBy: number) =>
  confirmedBy === 1 ? '1 Person erinnert sich so' : `${confirmedBy} Personen erinnern sich so`;

const ownOnly = (isAuthor: boolean) =>
  isAuthor ? 'Von dir eingetragen, noch nicht bestätigt' : 'Nur du erinnerst dich noch so';

/** Nobody remembers an image: it is one that is like it, or a drawing. */
const found = (confirmedBy: number) =>
  confirmedBy === 1 ? '1 Person findet das passend' : `${confirmedBy} Personen finden das passend`;

const ownImageOnly = (isAuthor: boolean) =>
  isAuthor ? 'Von dir hinzugefügt, noch nicht bestätigt' : 'Nur du findest das noch passend';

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

/** One text or image with what others say about it, and what one can do with it. */
export function RecallEntryItem({
  roomId,
  cardId,
  entry,
  confirmLabel,
  votesOnCard,
  isOpen,
  isAdmin,
  onLeaving,
}: {
  roomId: string;
  /** The one that is open. The text can have been written on another one, see `shownOn`. */
  cardId: string;
  entry: OwnRecallEntry;
  confirmLabel: string;
  votesOnCard: number;
  isOpen: boolean;
  isAdmin: boolean;
  /**
   * The text goes away: an admin has hidden it, or the user was the last one behind it,
   * as far as this page knew.
   */
  onLeaving: (isHidden: boolean) => void;
}) {
  const write = useRecallWrite(
    { roomId, cardId, untilShown: true },
    (change: () => Promise<void>) => change(),
  );
  const removeImage = useRemoveRecallImage();
  const isImage = isRecallImage(entry.kind);
  /** Says whether it was stored. */
  const run = async (change: () => Promise<void>, refused?: string) => {
    if (write.isPending) return false;
    try {
      await write.mutateAsync(change);
      return true;
    } catch (error) {
      // Also when the user has gone on to another question.
      const isGone = `${isImage ? 'Dieses Bild' : 'Dieser Text'} wurde gerade zurückgenommen.`;
      toast.error(recallErrorText(error, isGone, refused));
      return false;
    }
  };
  const takeBack = () =>
    run(async () => {
      await confirmRecallEntry(entry.id, false);
      // At once, before the page is closed. Always, because only the storage knows whether
      // anybody else still stands behind it.
      if (isImage) removeImage.mutate(entry.id);
    });
  const remove = async () => {
    if (await takeBack()) onLeaving(false);
  };
  const hide = async () => {
    if (await run(() => hideRecallEntry(entry.id, true), ONLY_ADMINS)) onLeaving(true);
  };

  // Taking it back empties a text that nobody else stands behind, whoever wrote it.
  const isLastBehindIt =
    entry.isConfirmed && entry.confirmedBy === 1 && entry.votes === Number(entry.isVotedFor);

  return (
    <li className={cn('space-y-3 p-4 transition-opacity', write.isPending && 'opacity-60')}>
      {isImage ? (
        <RecallImage kind={entry.kind} name={entry.body} />
      ) : (
        <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{entry.body}</p>
      )}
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
            onClick={() =>
              entry.isConfirmed ? takeBack() : run(() => confirmRecallEntry(entry.id, true))
            }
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
        {/* An own one that nobody else has confirmed can be deleted instead. */}
        {isAdmin && !isLastBehindIt && (
          <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={hide}>
            <EyeOff aria-hidden="true" />
            Ausblenden
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {[
          isLastBehindIt
            ? (isImage ? ownImageOnly : ownOnly)(entry.isAuthor)
            : (isImage ? found : remembered)(entry.confirmedBy),
          entry.votes > 0 && `${entry.votes} von ${votesOnCard} halten das für richtig`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </li>
  );
}
