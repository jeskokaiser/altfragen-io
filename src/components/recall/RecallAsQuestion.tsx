import { Link } from 'react-router-dom';
import { Callout } from '@/components/ds/Callout';
import { Button } from '@/components/ui/button';

/**
 * Says that a question of the university has been made of this card, so that nobody goes on
 * writing where it is not read any more.
 */
export function RecallAsQuestion({
  questionIds,
  from,
  isAdmin,
}: {
  /** See `questionsOf`. */
  questionIds: string[];
  /** The address of this card, to come back to. */
  from: string;
  isAdmin: boolean;
}) {
  if (questionIds.length === 0) {
    return (
      <Callout variant="neutral" title="Die Frage dazu wurde gelöscht">
        Daraus war schon eine Frage im Fragensatz geworden. Von selbst entsteht hier keine zweite.
      </Callout>
    );
  }
  return (
    <Callout
      title="Schon im Fragensatz"
      action={
        <div className="flex flex-wrap gap-2">
          {questionIds.map((id, n) => (
            <Button key={id} asChild size="sm" variant="outline">
              <Link to={`/question/${id}`} state={{ from }}>
                {questionIds.length === 1 ? 'Frage ansehen' : `Frage ${n + 1} ansehen`}
              </Link>
            </Button>
          ))}
        </div>
      }
    >
      Was ihr hier noch ändert{isAdmin && ' oder ausblendet'}, kommt dort nicht mehr an. Stimmt
      etwas nicht, ändere die Frage selbst.
    </Callout>
  );
}
