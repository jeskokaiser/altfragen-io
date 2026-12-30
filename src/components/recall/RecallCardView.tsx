import { useCallback } from 'react';
import { Link, useNavigationType } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { RecallSection } from '@/components/recall/RecallSection';
import { Button } from '@/components/ui/button';
import { useRecallCard } from '@/hooks/useRecallRoom';
import type { RecallKind, RecallRoom } from '@/types/RecallRoom';
import { cardTitle, semesterLabel } from '@/utils/recallCards';

const SECTIONS: RecallKind[] = ['question', 'answer', 'topic', 'number'];

/** One question of the exam: read, confirm, vote, add what is missing. */
export function RecallCardView({
  room,
  cardId,
  isOpen,
}: {
  room: RecallRoom;
  cardId: string;
  isOpen: boolean;
}) {
  const { data: entries, isError, refetch } = useRecallCard(room.id, cardId);
  const cameBack = useNavigationType() === 'POP';
  // The page stays the same for the browser, so it neither scrolls up nor reads the title.
  const arrive = useCallback(
    (heading: HTMLHeadingElement | null) => {
      if (!heading) return;
      heading.focus({ preventScroll: true });
      if (!cameBack) window.scrollTo(0, 0);
    },
    [cameBack],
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
        {isError ? <ErrorState onRetry={() => void refetch()} /> : <LoadingState />}
      </>
    );
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        {back}
        <p className="text-sm text-muted-foreground">
          {room.examName}, {semesterLabel(room)}
        </p>
        <h1
          ref={arrive}
          tabIndex={-1}
          className="break-words text-2xl font-semibold leading-tight focus-visible:ring-0 focus-visible:ring-offset-0 md:text-3xl"
        >
          {entries.length > 0 ? cardTitle(entries) : 'Diese Frage gibt es nicht mehr'}
        </h1>
      </div>
      {entries.length === 0 ? (
        <EmptyState
          title="Hier steht nichts mehr"
          description="Alle Texte zu dieser Frage wurden zurückgenommen, oder der Link ist unvollständig."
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
