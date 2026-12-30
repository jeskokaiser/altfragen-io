import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useRecallDraft } from '@/hooks/useRecallDraft';

/** From one question to the field for the next. */
export function NextRecallQuestion({ roomId, cardId }: { roomId: string; cardId: string }) {
  const { draft, clear } = useRecallDraft(`${roomId}/new/topic`);
  const { text, openedFor, isSaving } = draft;
  // Whoever came by "Meinst du diese?" is done with the keyword they had typed. Any other
  // text in that field is for a question that is still to be created.
  const isDone = !isSaving && openedFor?.id === cardId && openedFor.topic === text;
  return (
    <Button asChild variant="outline" className="w-full sm:w-auto">
      <Link
        to={`/recall/${roomId}`}
        state={{ next: true }}
        onClick={() => {
          if (isDone) clear();
        }}
      >
        <Plus aria-hidden="true" />
        Nächste Frage eintragen
      </Link>
    </Button>
  );
}
