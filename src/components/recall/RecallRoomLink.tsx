import { Link } from 'react-router-dom';
import { format, startOfDay } from 'date-fns';
import { NotebookPen } from 'lucide-react';
import { Callout } from '@/components/ds/Callout';
import { Button } from '@/components/ui/button';
import { useHasCome } from '@/hooks/useRecallRoom';
import type { RecallRoom } from '@/types/RecallRoom';
import { roomTitle } from '@/utils/recallRooms';

/** The way into the room of an exam, from the day it opens. Before there is nothing to do. */
export function RecallRoomLink({ room }: { room: RecallRoom }) {
  const opensToday = useHasCome(startOfDay(new Date(room.opensAt)).toISOString());
  const isOpen = useHasCome(room.opensAt);
  if (!opensToday) return null;

  return (
    <Callout
      icon={<NotebookPen />}
      title={`Gedächtnisprotokoll ${roomTitle(room)}`}
      action={
        isOpen && (
          <Button asChild size="sm">
            <Link to={`/recall/${room.id}`}>Fragen sammeln</Link>
          </Button>
        )
      }
    >
      {isOpen
        ? 'Schreibt gemeinsam auf, was ihr noch wisst. Auch Bruchstücke helfen.'
        : `Ab ${format(new Date(room.opensAt), "HH:mm 'Uhr'")}, wenn alle Durchgänge vorbei sind, schreibt ihr hier gemeinsam auf, was ihr noch wisst.`}
    </Callout>
  );
}
