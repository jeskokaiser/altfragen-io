import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { RecallSection } from '@/components/recall/RecallSection';
import { Button } from '@/components/ui/button';
import { RecallOffline } from '@/components/recall/RecallOffline';
import { useHasRecallDraft } from '@/hooks/useRecallDraft';
import { useArrival, useRecallCard, type RecallLive } from '@/hooks/useRecallRoom';
import type { RecallKind, RecallRoom } from '@/types/RecallRoom';
import { cardTitle } from '@/utils/recallCards';
import { roomTitle } from '@/utils/recallRooms';

const SECTIONS: RecallKind[] = ['question', 'answer', 'topic', 'number'];

/** One question of the exam: read, confirm, vote, add what is missing. */
export function RecallCardView({
  room,
  cardId,
  live,
  isOpen,
  isAdmin,
}: {
  room: RecallRoom;
  cardId: string;
  live: RecallLive;
  isOpen: boolean;
  isAdmin: boolean;
}) {
  const { entries, isError, refetch } = useRecallCard(room.id, cardId, live);
  const arrive = useArrival();
  const isWriting = useHasRecallDraft(`${room.id}/${cardId}/`);
  // Somebody can take the last text back while another one is typing here. Then the
  // fields stay, also once the text is stored and not read again yet.
  const [hasWritten, setHasWritten] = useState(false);
  if (isWriting && !hasWritten) setHasWritten(true);
  const isGone = entries?.length === 0 && !hasWritten;
  // Whatever was read or clicked here is gone with the last text, also on the first page.
  const [hadTexts, setHadTexts] = useState(false);
  if (entries?.length && !hadTexts) setHadTexts(true);
  const focus = useCallback(
    (title: HTMLHeadingElement | null) => title?.focus({ preventScroll: true }),
    [],
  );

  const back = (
    <Button asChild variant="ghost" size="sm" className="-ml-3">
      <Link to={`/recall/${room.id}`}>
        <ArrowLeft aria-hidden="true" />
        Alle Fragen
      </Link>
    </Button>
  );

  if (!entries) {
    return (
      <>
        {back}
        <h1 className="sr-only">Gedächtnisprotokoll</h1>
        {isError ? <ErrorState onRetry={() => void refetch()} /> : <LoadingState />}
      </>
    );
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        {back}
        <p className="text-sm text-muted-foreground">{roomTitle(room)}</p>
        <h1
          // Another title, which gets the focus: whatever had it is gone as well.
          key={String(isGone)}
          ref={isGone && hadTexts ? focus : arrive}
          tabIndex={-1}
          className="line-clamp-3 break-words text-2xl font-semibold leading-tight focus-visible:ring-0 focus-visible:ring-offset-0 md:text-3xl"
        >
          {isGone ? 'Diese Frage gibt es nicht mehr' : cardTitle(entries)}
        </h1>
      </div>
      {isError && <RecallOffline />}
      {isGone ? (
        <EmptyState
          title="Hier steht nichts mehr"
          description="Alle Texte zu dieser Frage wurden zurückgenommen oder ausgeblendet, oder der Link ist unvollständig."
        />
      ) : (
        <>
          {SECTIONS.map((kind) => (
            <RecallSection
              key={kind}
              roomId={room.id}
              cardId={cardId}
              kind={kind}
              entries={entries}
              isOpen={isOpen}
              isAdmin={isAdmin}
            />
          ))}
          {isOpen && (
            <Button asChild variant="outline" className="w-full sm:w-auto">
              <Link to={`/recall/${room.id}`} state={{ next: true }}>
                <Plus aria-hidden="true" />
                Nächste Frage eintragen
              </Link>
            </Button>
          )}
        </>
      )}
    </div>
  );
}
