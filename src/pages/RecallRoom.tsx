import { Link, useParams } from 'react-router-dom';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { Callout } from '@/components/ds/Callout';
import { Page, PageHeader } from '@/components/ds/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { RecallCardList } from '@/components/recall/RecallCardList';
import { RecallCardView } from '@/components/recall/RecallCardView';
import { Button } from '@/components/ui/button';
import { useAdminRole } from '@/hooks/useAdminRole';
import {
  useHasCome,
  useRecallLive,
  useRecallRoom,
  useRemoveLeftRecallImages,
} from '@/hooks/useRecallRoom';
import type { RecallRoom } from '@/types/RecallRoom';

function OpenOrClosed({ room, cardId }: { room: RecallRoom; cardId?: string }) {
  const isOpen = useHasCome(room.opensAt);
  // Whoever sees the room is a member of its university, so an admin is one of it, too.
  const { isAdmin } = useAdminRole();
  // Here and not in the two views, so that it goes on while somebody moves between them.
  const live = useRecallLive(room.id);
  useRemoveLeftRecallImages();
  return (
    <>
      {!isOpen && (
        <Callout className="mb-6" title="Eintragen geht gerade nicht">
          Dieser Raum ist geschlossen, bis alle Durchgänge der Klausur vorbei sind: bis{' '}
          {format(new Date(room.opensAt), "EEEE, d. MMMM yyyy, HH:mm 'Uhr'", { locale: de })}.
        </Callout>
      )}
      {cardId ? (
        // A key: what is typed for one card must not appear on the next.
        <RecallCardView
          key={cardId}
          room={room}
          cardId={cardId}
          live={live}
          isOpen={isOpen}
          isAdmin={isAdmin}
        />
      ) : (
        <RecallCardList room={room} live={live} isOpen={isOpen} isAdmin={isAdmin} />
      )}
    </>
  );
}

/**
 * Where the members of a university write down together what they remember of an exam.
 * Nobody gets here without the link of a room that an admin has created.
 */
const RecallRoomPage = () => {
  const { roomId = '', cardId } = useParams();
  const { data: room, isError, refetch } = useRecallRoom(roomId);

  if (room) {
    return (
      <Page width="reading">
        <OpenOrClosed key={room.id} room={room} cardId={cardId} />
      </Page>
    );
  }
  return (
    <Page width="reading">
      <PageHeader title="Gedächtnisprotokoll" />
      {room === null ? (
        <EmptyState
          title="Diesen Raum gibt es nicht"
          description="Vielleicht ist der Link unvollständig, oder der Raum gehört zu einer anderen Uni. Zugang haben nur Mitglieder der Uni mit bestätigter E-Mail-Adresse."
          action={
            <Button asChild variant="outline">
              <Link to="/dashboard">Zum Dashboard</Link>
            </Button>
          }
        />
      ) : isError ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : (
        <LoadingState />
      )}
    </Page>
  );
};

export default RecallRoomPage;
