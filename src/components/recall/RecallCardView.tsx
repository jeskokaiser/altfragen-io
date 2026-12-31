import { useCallback, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Callout } from '@/components/ds/Callout';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { MergeRecallCards } from '@/components/recall/MergeRecallCards';
import { NextRecallQuestion } from '@/components/recall/NextRecallQuestion';
import { RecallAsQuestion } from '@/components/recall/RecallAsQuestion';
import { RecallComments } from '@/components/recall/RecallComments';
import { RecallImages } from '@/components/recall/RecallImages';
import { RecallSection } from '@/components/recall/RecallSection';
import { RecallTogether } from '@/components/recall/RecallTogether';
import { Button } from '@/components/ui/button';
import { RecallOffline } from '@/components/recall/RecallOffline';
import { useHasRecallDraft } from '@/hooks/useRecallDraft';
import {
  useArrival,
  useRecallCard,
  useRecallEntries,
  useTakenOverCards,
  type RecallLive,
} from '@/hooks/useRecallRoom';
import type { RecallRoom, RecallTextKind } from '@/types/RecallRoom';
import { cardsPutHere, cardTitle, questionsOf } from '@/utils/recallCards';
import { roomTitle } from '@/utils/recallRooms';
import { doublesOfCard } from '@/utils/similarRecallCards';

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
  const { entries, allEntries, comments, shownOn, isError, refetch } = useRecallCard(
    room.id,
    cardId,
    live,
  );
  const { takenOver, isWaiting } = useTakenOverCards(room.id, live);
  const arrive = useArrival();
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const [message, setMessage] = useState('');
  // Whoever comes from the list has all texts of the room already. For anybody else they
  // are too much to read just for this hint.
  const { entries: ofRoom } = useRecallEntries(room.id, live, false);
  const doubles = useMemo(() => (ofRoom ? doublesOfCard(ofRoom, shownOn) : []), [ofRoom, shownOn]);
  // What was known at first sight. Never later, and without them it keeps its place: it
  // would push around what somebody is about to click on.
  const [hint, setHint] = useState(doubles);
  // Otherwise the dialog would come back by itself with the room.
  if (isMerging && !isOpen) setIsMerging(false);
  const isWriting = useHasRecallDraft(`${room.id}/${cardId}/`);
  // Somebody can take the last text back while another one is typing here. Then the
  // fields stay, also once the text is stored and not read again yet.
  const [hasWritten, setHasWritten] = useState(false);
  if (isWriting && !hasWritten) setHasWritten(true);
  const isGone = entries?.length === 0 && !hasWritten;
  // Whatever was read or clicked here is gone with the last text, also on the first page.
  const [hadTexts, setHadTexts] = useState(false);
  if (entries?.length && !hadTexts) setHadTexts(true);
  const focus = useCallback((title: HTMLHeadingElement | null) => {
    titleRef.current = title;
    title?.focus({ preventScroll: true });
  }, []);
  const arriveAt = useCallback(
    (title: HTMLHeadingElement | null) => {
      titleRef.current = title;
      arrive(title);
    },
    [arrive],
  );

  const back = (
    <Button asChild variant="ghost" size="sm" className="-ml-3">
      <Link to={`/recall/${room.id}`}>
        <ArrowLeft aria-hidden="true" />
        Alle Fragen
      </Link>
    </Button>
  );

  if (!entries || !allEntries || !comments || isWaiting) {
    return (
      <>
        {back}
        <h1 className="sr-only">Gedächtnisprotokoll</h1>
        {isError ? <ErrorState onRetry={() => void refetch()} /> : <LoadingState />}
      </>
    );
  }

  const putHere = cardsPutHere(allEntries);
  const cardsHere = [...new Set([cardId, shownOn, ...putHere.map(({ id }) => id)])];
  const questions = questionsOf(cardsHere, takenOver);
  // An admin is rather told once too often than not at all.
  const mayBeQuestion = !takenOver || !!questions?.length;
  const section = (kind: RecallTextKind) => (
    <RecallSection
      roomId={room.id}
      cardId={cardId}
      cardsHere={cardsHere}
      kind={kind}
      entries={entries}
      mayBeQuestion={mayBeQuestion}
      isOpen={isOpen}
      isAdmin={isAdmin}
    />
  );
  const commentsHere = (
    <RecallComments
      roomId={room.id}
      cardId={cardId}
      cardsHere={cardsHere}
      comments={comments}
      isGone={isGone}
      isOpen={isOpen}
      isAdmin={isAdmin}
    />
  );
  const mergeButton = (label: string) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-haspopup="dialog"
      onClick={(event) => {
        openerRef.current = event.currentTarget;
        setMessage('');
        setIsMerging(true);
      }}
    >
      {label}
    </Button>
  );
  const afterMerging = (hasMerged: boolean) => {
    if (hasMerged) {
      setMessage('Zusammengelegt. Ganz unten lassen sich die Fragen wieder trennen.');
      setHint([]);
    } else {
      openerRef.current?.focus();
      // It can be gone, or hidden with the hint.
      if (document.activeElement === openerRef.current) return;
    }
    titleRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        {back}
        <p className="text-sm text-muted-foreground">{roomTitle(room)}</p>
        <h1
          // Another title, which gets the focus: whatever had it is gone as well.
          key={String(isGone)}
          ref={isGone && hadTexts ? focus : arriveAt}
          tabIndex={-1}
          className="line-clamp-3 break-words text-2xl font-semibold leading-tight focus-visible:ring-0 focus-visible:ring-offset-0 md:text-3xl"
        >
          {isGone ? 'Diese Frage gibt es nicht mehr' : cardTitle(entries)}
        </h1>
        <p role="status" className="text-sm text-muted-foreground empty:sr-only">
          {message}
        </p>
      </div>
      {isError && <RecallOffline />}
      {questions && (
        <RecallAsQuestion
          questionIds={questions}
          from={`/recall/${room.id}/${cardId}`}
          isAdmin={isAdmin}
        />
      )}
      {isGone ? (
        <>
          <EmptyState
            title="Hier steht nichts mehr"
            description="Alles zu dieser Frage wurde zurückgenommen oder ausgeblendet, oder der Link ist unvollständig."
          />
          {/* Somebody may want to take theirs back, or an admin to hide one. */}
          {commentsHere}
        </>
      ) : (
        <>
          {isOpen && hint.length > 0 && (
            <Callout
              variant="neutral"
              className={doubles.length === 0 ? 'invisible' : undefined}
              title="Vielleicht doppelt"
              action={mergeButton('Vergleichen')}
            >
              <span className="break-words">
                {hint.length === 1
                  ? `„${hint[0].title}“ könnte dieselbe Frage sein.`
                  : `${hint.length} andere könnten dieselbe Frage sein.`}
              </span>
            </Callout>
          )}
          {section('question')}
          {section('answer')}
          <RecallImages
            roomId={room.id}
            cardId={cardId}
            cardsHere={cardsHere}
            entries={entries}
            mayBeQuestion={mayBeQuestion}
            isOpen={isOpen}
            isAdmin={isAdmin}
          />
          {commentsHere}
          {section('topic')}
          {section('number')}
          {isOpen && (
            <RecallTogether
              roomId={room.id}
              cardId={cardId}
              putHere={putHere}
              onSplit={() => setMessage('')}
              mergeButton={mergeButton('Mit einer anderen Frage zusammenlegen')}
            />
          )}
          <MergeRecallCards
            isOpen={isMerging}
            onClose={() => setIsMerging(false)}
            onClosed={afterMerging}
            roomId={room.id}
            cardId={cardId}
            shownOn={shownOn}
            size={1 + putHere.length}
            title={cardTitle(entries)}
            live={live}
          />
          {isOpen && <NextRecallQuestion roomId={room.id} cardId={cardId} />}
        </>
      )}
    </div>
  );
}
