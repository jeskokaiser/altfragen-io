import { useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronRight, NotebookPen } from 'lucide-react';
import { PageHeader } from '@/components/ds/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { RecallEntryForm } from '@/components/recall/RecallEntryForm';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { useRecallEntries, useRecallWrite } from '@/hooks/useRecallRoom';
import { addRecallCard } from '@/services/recallRooms';
import type { RecallRoom } from '@/types/RecallRoom';
import { groupRecallCards, semesterLabel, type RecallCard } from '@/utils/recallCards';

function CardRows({
  roomId,
  title,
  cards,
}: {
  roomId: string;
  title: string;
  cards: RecallCard[];
}) {
  if (cards.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">
        {title} <span className="tabular-nums text-muted-foreground">({cards.length})</span>
      </h2>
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
                    {card.isBeingWritten ? (
                      <Badge variant="info">Wird gerade eingetragen</Badge>
                    ) : (
                      card.gaps.map((gap) => (
                        <Badge key={gap} variant="outline">
                          {gap}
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
export function RecallCardList({ room, isOpen }: { room: RecallRoom; isOpen: boolean }) {
  const { data: entries, dataUpdatedAt, isError, refetch } = useRecallEntries(room.id);
  const navigate = useNavigate();
  const wantsNext = useLocation().state?.next === true;
  const add = useRecallWrite(room.id, addRecallCard);
  // The same one for every try, or a reply that got lost would leave two cards.
  const newCardId = useRef(crypto.randomUUID());

  const addCard = async (topic: string) => {
    const id = newCardId.current;
    await add.mutateAsync({ id, roomId: room.id, topic });
    navigate(`/recall/${room.id}/${id}`);
  };

  const cards = groupRecallCards(entries ?? [], dataUpdatedAt);
  return (
    <div className="space-y-8">
      <PageHeader
        className="mb-0 md:mb-0"
        eyebrow="Gedächtnisprotokoll"
        title={`${room.examName}, ${semesterLabel(room)}`}
        description="Schreibt gemeinsam auf, was ihr noch wisst. Auch Bruchstücke helfen. Andere sehen nicht, von wem ein Text ist."
      />
      {isOpen && (
        <Card>
          <CardContent className="p-4 md:p-6">
            <RecallEntryForm
              label="Neue Frage: Worum ging es?"
              hint="Ein Stichwort reicht, zum Beispiel „Aortenstenose, Auskultation“. Alles Weitere kommt danach."
              submitLabel="Frage anlegen"
              maxLength={200}
              field="line"
              autoFocus={wantsNext}
              onSubmit={addCard}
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
        roomId={room.id}
        title="Hier fehlt noch etwas"
        cards={cards.filter((card) => card.gaps.length > 0)}
      />
      <CardRows
        roomId={room.id}
        title="Vollständig"
        cards={cards.filter((card) => card.gaps.length === 0)}
      />
    </div>
  );
}
