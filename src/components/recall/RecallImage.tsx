import { ImageOff } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import { useRecallImage } from '@/hooks/useRecallRoom';
import type { RecallKind } from '@/types/RecallRoom';

/** Always as high, so that nothing below it moves when the file arrives. */
export const IMAGE_BOX =
  'flex h-64 items-center justify-center overflow-hidden rounded-md border bg-muted md:h-80';

/** An image on a card, by the `body` of its entry, and when it is to be shown. */
export function RecallImage({ kind, name }: { kind: RecallKind; name: string }) {
  const { data: file, isError, isFetching, refetch } = useRecallImage(name);
  const url = useObjectUrl(file);
  const isForSolution = kind === 'solution_image';
  return (
    <div className="space-y-2">
      <Badge variant="secondary">
        {isForSolution ? 'Zur Lösung, erst nach der Antwort' : 'Zur Frage'}
      </Badge>
      <div className={IMAGE_BOX}>
        {url ? (
          <img
            src={url}
            alt={isForSolution ? 'Bild zur Lösung' : 'Bild zur Frage'}
            className="max-h-full max-w-full object-contain"
          />
        ) : isError ? (
          <div className="space-y-2 p-4 text-center text-sm text-muted-foreground">
            <ImageOff aria-hidden="true" className="mx-auto size-6" />
            <p>Das Bild lässt sich gerade nicht laden.</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
              {isFetching ? 'Wird geladen …' : 'Erneut versuchen'}
            </Button>
          </div>
        ) : (
          <Skeleton className="size-full" />
        )}
      </div>
    </div>
  );
}
