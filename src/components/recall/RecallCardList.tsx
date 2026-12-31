import { useMemo, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight, NotebookPen } from 'lucide-react';
import { PageHeader } from '@/components/ds/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { RecallEntryForm } from '@/components/recall/RecallEntryForm';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { RecallHiddenTexts } from '@/components/recall/RecallHiddenTexts';
import { RecallOffline } from '@/components/recall/RecallOffline';
import { SimilarRecallCards } from '@/components/recall/SimilarRecallCards';
import { useRecallDraft } from '@/hooks/useRecallDraft';
import {
  useArrival,
  useRecallEntries,
  useRecallWrite,
  useTakenOverCards,
  type RecallLive,
} from '@/hooks/useRecallRoom';
import { addRecallCard } from '@/services/recallRooms';
import type { RecallRoom } from '@/types/RecallRoom';
import { groupRecallCards, questionsOf, type RecallCard } from '@/utils/recallCards';
import { roomTitle } from '@/utils/recallRooms';
import { cardsWithDouble } from '@/utils/similarRecallCards';

function CardRows({
  roomId,
  title,
  description,
  cards,
  doubles,
  badges,
}: {
  roomId: string;
  title: string;
  description?: string;
  cards: RecallCard[];
  /** The ids of those that somebody has maybe entered twice. */
  doubles: ReadonlySet<string>;
  /** What there is to say about the state of a card. */
  badges: (card: RecallCard) => string[];
}) {
  if (cards.length === 0) return null;
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">
          {title} <span className="tabular-nums text-muted-foreground">({cards.length})</span>
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <Card>
        <ul className="divide-y">
          {cards.map((card) => (
            <li key={card.id}>
              <Link
                to={`/recall/${roomId}/${card.id}`}
                className="flex min-h-14 items-center gap-3 p-4 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="line-clamp-2 break-words font-semibold">{card.title}</p>
                  <div className="flex flex-wrap gap-1.5 empty:hidden">
                    {card.number && <Badge variant="secondary">Nr. {card.number}</Badge>}
                    {doubles.has(card.id) && <Badge variant="info">Vielleicht doppelt</Badge>}
                    {card.isBeingWritten ? (
                      <Badge variant="info">Wird gerade eingetragen</Badge>
                    ) : (
                      badges(card).map((badge) => (
                        <Badge key={badge} variant="outline">
                          {badge}
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** What is already there, first what still has gaps, and the field for a new question. */
export function RecallCardList({
  room,
  live,
  isOpen,
  isAdmin,
}: {
  room: RecallRoom;
  live: RecallLive;
  isOpen: boolean;
  isAdmin: boolean;
}) {
  const { entries: loaded, dataUpdatedAt, isError, refetch } = useRecallEntries(room.id, live);
  const { takenOver, isWaiting } = useTakenOverCards(room.id, live);
  const entries = isWaiting ? undefined : loaded;
  const navigate = useNavigate();
  const wantsNext = useLocation().state?.next === true;
  const add = useRecallWrite({ roomId: room.id, cardId: 'new' }, addRecallCard);
  const place = `${room.id}/new/topic`;
  const { draft, change } = useRecallDraft(place);
  const arrive = useArrival();
  const viewRef = useRef<HTMLDivElement>(null);

  const addCard = async (topic: string) => {
    // Sent again it must stay the same card, because maybe only the reply got lost.
    // Another keyword is another question.
    const { id } = draft.sentAs?.text === topic ? draft.sentAs : { id: crypto.randomUUID() };
    change({ sentAs: { id, text: topic } });
    await add.mutateAsync({ id, topic, roomId: room.id });
    // Whoever has moved on meanwhile stays where they are.
    if (viewRef.current) navigate(`/recall/${room.id}/${id}`);
  };

  const cards = groupRecallCards(entries ?? [], dataUpdatedAt);
  // In a closed room nobody can put them together.
  const doubles = useMemo(() => cardsWithDouble((isOpen && entries) || []), [entries, isOpen]);
  // What is missing on one that is a question already is to be added there, not here.
  const questionsOn = ({ cardIds }: RecallCard) => questionsOf(cardIds, takenOver);
  const open = cards.filter((card) => !questionsOn(card));
  const rows = { roomId: room.id, doubles, badges: ({ gaps }: RecallCard) => gaps };
  return (
    <div ref={viewRef} className="space-y-8">
      <PageHeader
        titleRef={arrive}
        className="mb-0 md:mb-0"
        eyebrow="Gedächtnisprotokoll"
        title={roomTitle(room)}
        description="Schreibt gemeinsam auf, was ihr noch wisst. Auch Bruchstücke helfen. Andere sehen nicht, wer was eingetragen hat."
      />
      {entries && isError && <RecallOffline />}
      {(isOpen || draft.text) && (
        <Card>
          <CardContent className="p-4 md:p-6">
            <RecallEntryForm
              place={place}
              label="Neue Frage: Worum ging es?"
              hint="Ein Stichwort reicht, zum Beispiel „Aortenstenose, Auskultation“. Alles Weitere kommt danach."
              submitLabel="Frage anlegen"
              maxLength={200}
              field="line"
              autoFocus={wantsNext}
              isOpen={isOpen}
              onSubmit={addCard}
              // Not while it is being saved: it would find the very question it creates.
              belowField={
                entries &&
                isOpen &&
                !draft.isSaving && (
                  <SimilarRecallCards
                    roomId={room.id}
                    entries={entries}
                    text={draft.text}
                    onOpen={(id) => change({ openedFor: { id, topic: draft.text } })}
                  />
                )
              }
            />
          </CardContent>
        </Card>
      )}
      {!entries && (isError ? <ErrorState onRetry={() => void refetch()} /> : <LoadingState />)}
      {entries && cards.length === 0 && isOpen && (
        <EmptyState
          icon={<NotebookPen />}
          title="Noch steht hier nichts"
          description="Mach den Anfang mit einem Stichwort."
        />
      )}
      <CardRows
        {...rows}
        title="Hier fehlt noch etwas"
        cards={open.filter((card) => card.gaps.length > 0)}
      />
      <CardRows
        {...rows}
        title="Vollständig"
        cards={open.filter((card) => card.gaps.length === 0)}
      />
      <CardRows
        {...rows}
        title="Schon übernommen"
        description="Daraus sind Fragen im Fragensatz geworden. Was ihr hier noch ändert, kommt dort nicht mehr an."
        cards={cards.filter(questionsOn)}
        badges={(card) => (questionsOn(card)?.length ? [] : ['Frage gelöscht'])}
      />
      {isAdmin && entries && <RecallHiddenTexts roomId={room.id} entries={entries} />}
    </div>
  );
}
