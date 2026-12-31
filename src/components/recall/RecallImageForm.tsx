import {
  useCallback,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type RefObject,
} from 'react';
import { ImagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { IMAGE_BOX } from '@/components/recall/RecallImage';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import { useRecallDraft } from '@/hooks/useRecallDraft';
import { recallErrorText, useRecallWrite } from '@/hooks/useRecallRoom';
import { reportError } from '@/lib/errorReporting';
import type { PickedRecallImage } from '@/lib/recallDrafts';
import { sendRecallImage, showRecallImage } from '@/services/recallImages';
import type { RecallImageKind } from '@/types/RecallRoom';
import { drawAnew } from '@/utils/drawAnew';

const KINDS: { kind: RecallImageKind; label: string; explanation: string }[] = [
  {
    kind: 'question_image',
    label: 'Mit der Frage',
    explanation: 'Man braucht es, um die Frage zu beantworten.',
  },
  {
    kind: 'solution_image',
    label: 'Erst nach der Antwort',
    explanation: 'Es erklärt die richtige Antwort.',
  },
];

/** How often the file goes out before the user is told that it does not work. */
const TRIES = 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Picks an image, shows it as it will be sent, and adds it to the card. What is picked
 * stays when somebody goes to another question and comes back, as with a text.
 */
export function RecallImageForm({
  roomId,
  cardId,
  place,
  isOpen,
  focusAfter,
  onPicked,
  onStored,
}: {
  roomId: string;
  cardId: string;
  /** Where the image is kept until it is stored, see `useRecallDraft`. */
  place: string;
  isOpen: boolean;
  /** Gets the focus once the image is stored. */
  focusAfter: RefObject<HTMLElement>;
  onPicked: () => void;
  onStored: () => void;
}) {
  const id = useId();
  const { draft, change, clear } = useRecallDraft(place);
  const { image, isSaving, error } = draft;
  const preview = useObjectUrl(image?.file);
  const show = useRecallWrite({ roomId, cardId }, showRecallImage);
  const pickerRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [isPreparing, setIsPreparing] = useState(false);
  const [cannotOpen, setCannotOpen] = useState(false);
  // Only after a click: what had the focus until then is gone, and what comes instead takes it.
  const wantsFocus = useRef(false);
  const takeFocus = useCallback((element: HTMLButtonElement | null) => {
    if (!element || !wantsFocus.current) return;
    wantsFocus.current = false;
    element.focus();
  }, []);

  const pick = async ({ target }: ChangeEvent<HTMLInputElement>) => {
    const [file] = target.files ?? [];
    // Or the same file could not be picked again.
    target.value = '';
    if (!file || isPreparing) return;
    onPicked();
    setCannotOpen(false);
    setIsPreparing(true);
    try {
      const drawn = await drawAnew(file);
      // That takes a moment for a large photo. Not when somebody types elsewhere by now.
      const { activeElement } = document;
      wantsFocus.current =
        activeElement === document.body || !!pickerRef.current?.contains(activeElement);
      change({
        image: { id: crypto.randomUUID(), kind: 'question_image', file: drawn },
        error: undefined,
      });
    } catch {
      setCannotOpen(true);
    } finally {
      setIsPreparing(false);
    }
  };

  /**
   * Asks after every try whether the image is shown, because the reply to the one before may
   * have got lost. Only these questions are writes to the card: the others must not wait for
   * a file on a slow connection.
   */
  const send = async (picked: PickedRecallImage) => {
    const { id: imageId, kind, file } = picked;
    let isAnswered = true;
    for (let tries = 0; ; tries += 1) {
      if (await show.mutateAsync({ id: imageId, cardId, kind })) return;
      if (tries === TRIES || !isAnswered) throw new Error('recall: the image did not get through');
      if (tries > 0) await pause(1000 * tries);
      try {
        isAnswered = await sendRecallImage(imageId, file);
        // The next try is another image. If this one still arrives, nobody sees it, and a
        // later visit deletes it.
        if (!isAnswered) change({ image: { ...picked, id: crypto.randomUUID() } });
      } catch (failure) {
        reportError(failure, 'send-recall-image');
      }
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!image || isSaving || !isOpen) return;
    change({ isSaving: true, error: undefined });
    try {
      await send(image);
      // Not when somebody types elsewhere by now.
      if (formRef.current?.contains(document.activeElement)) focusAfter.current?.focus();
      clear();
      onStored();
    } catch (failure) {
      const reason = recallErrorText(
        failure,
        'Mehr Bilder gehen hier nicht: höchstens 10 je Frage und 60 je Person im ganzen Raum.',
        undefined,
        'Dieses Bild wurde schon zurückgenommen oder ausgeblendet.',
      );
      change({ isSaving: false, error: reason });
      if (!formRef.current) toast.error(`Bild: ${reason} Es steht noch bei seiner Frage.`);
    }
  };

  if (!image) {
    return (
      <div ref={pickerRef} className="space-y-2">
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          aria-label="Bild auswählen"
          tabIndex={-1}
          className="sr-only"
          onChange={pick}
        />
        <Button
          ref={takeFocus}
          type="button"
          variant="ghost"
          size="sm"
          aria-describedby={`${id}-hint`}
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus aria-hidden="true" />
          {isPreparing ? 'Bild wird vorbereitet …' : 'Bild hinzufügen'}
        </Button>
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          Zum Beispiel eine Skizze oder ein ähnliches EKG. Bitte keine Fotos aus der Klausur und
          nichts, woran man Personen erkennt.
        </p>
        {cannotOpen && (
          <p role="alert" className="text-sm text-danger-strong">
            Dieses Bild lässt sich hier nicht öffnen. Nimm am besten ein JPG oder PNG.
          </p>
        )}
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-3">
      <div className={IMAGE_BOX}>
        {preview && (
          <img
            src={preview}
            alt="Dein ausgewähltes Bild"
            className="max-h-full max-w-full object-contain"
          />
        )}
      </div>
      <RadioGroup
        aria-label="Wann soll das Bild zu sehen sein?"
        value={image.kind}
        disabled={isSaving}
        // Another id: under the old one it may have been announced as the other kind.
        onValueChange={(kind: RecallImageKind) =>
          change({ image: { ...image, id: crypto.randomUUID(), kind }, error: undefined })
        }
        className="gap-0 divide-y rounded-md border"
      >
        {KINDS.map(({ kind, label, explanation }) => (
          <label
            key={kind}
            htmlFor={`${id}-${kind}`}
            className="flex min-h-12 cursor-pointer items-start gap-3 p-3 transition-colors hover:bg-muted has-[[data-state=checked]]:bg-muted"
          >
            <RadioGroupItem
              ref={kind === image.kind ? takeFocus : undefined}
              id={`${id}-${kind}`}
              value={kind}
              className="mt-1 shrink-0"
            />
            <span className="min-w-0 flex-1 text-sm">
              <span className="block font-semibold">{label}</span>
              <span className="block text-muted-foreground">{explanation}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {error && (
        <p role="alert" className="text-sm text-danger-strong">
          {error}
        </p>
      )}
      {!isOpen && (
        <p role="status" className="text-sm text-muted-foreground">
          Der Raum ist geschlossen. Dein Bild bleibt hier stehen, bis du die Seite neu lädst oder
          schließt.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {/* Not disabled while it saves, or the focus would be lost. */}
        <Button type="submit" size="sm" disabled={!isOpen}>
          {isSaving ? 'Wird hochgeladen …' : 'Bild hinzufügen'}
        </Button>
        {!isSaving && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              wantsFocus.current = true;
              clear();
            }}
          >
            Verwerfen
          </Button>
        )}
      </div>
    </form>
  );
}
