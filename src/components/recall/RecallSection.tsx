import { useEffect, useId, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { RecallEntryForm } from '@/components/recall/RecallEntryForm';
import { RecallEntryItem } from '@/components/recall/RecallEntryItem';
import { Callout } from '@/components/ds/Callout';
import { useDraftPlace, useRecallDraft } from '@/hooks/useRecallDraft';
import { useRecallWrite } from '@/hooks/useRecallRoom';
import { useSteadyOrder } from '@/hooks/useSteadyOrder';
import { addRecallEntry } from '@/services/recallRooms';
import type { RecallKind, ShownRecallText } from '@/types/RecallRoom';
import { ANSWERS_PER_QUESTION, mostConfirmed } from '@/utils/recallCards';

const COPY = {
  question: {
    title: 'Fragetext',
    confirm: 'Stand so da',
    label: 'Wie lautete die Frage?',
    hint: 'Sinngemäß reicht.',
    submit: 'Fragetext eintragen',
    another: 'Andere Fassung eintragen',
    maxLength: 2000,
    field: 'text',
  },
  answer: {
    title: 'Antworten',
    confirm: 'Stand so da',
    label: 'Antwort ergänzen',
    hint: 'Ohne Buchstaben, die Reihenfolge ist egal.',
    submit: 'Antwort eintragen',
    another: null,
    maxLength: 2000,
    field: 'line',
  },
  topic: {
    title: 'Stichwort',
    confirm: 'Kam dran',
    label: 'Worum ging es?',
    hint: undefined,
    submit: 'Stichwort eintragen',
    another: 'Anderes Stichwort eintragen',
    maxLength: 200,
    field: 'line',
  },
  number: {
    title: 'Nummer in der Klausur',
    confirm: 'Stimmt',
    label: 'Welche Nummer hatte die Frage?',
    hint: 'Nur ein Hinweis: Die Reihenfolge war vielleicht nicht bei allen gleich.',
    submit: 'Nummer eintragen',
    another: 'Andere Nummer eintragen',
    maxLength: 3,
    field: 'number',
  },
} as const satisfies Record<RecallKind, unknown>;

/** All texts of one kind on a card, and the field for one more. */
export function RecallSection({
  roomId,
  cardId,
  cardsHere,
  kind,
  entries,
  isOpen,
  isAdmin,
}: {
  roomId: string;
  cardId: string;
  /** All cards that are together here, first the one that is open. */
  cardsHere: string[];
  kind: RecallKind;
  /** All texts of the card, oldest first. */
  entries: ShownRecallText[];
  isOpen: boolean;
  isAdmin: boolean;
}) {
  const headingId = useId();
  const copy = COPY[kind];
  const [wantsAnother, setWantsAnother] = useState(false);
  const [leaving, setLeaving] = useState<{ id: string; isHidden: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const add = useRecallWrite({ roomId, cardId }, addRecallEntry);
  // Also what one has typed for a card that somebody has put to this one meanwhile: no link
  // leads there any more. It is still stored on that card, and goes with it.
  const draftPlaces = cardsHere.map((id) => `${roomId}/${id}/${kind}`);
  const draftPlace = useDraftPlace(draftPlaces);
  const draftCard = cardsHere[draftPlaces.indexOf(draftPlace)];
  const hasDraft = useRecallDraft(draftPlace).draft.text !== '';

  // Only answers do not begin with the favourite.
  const texts = useSteadyOrder(
    kind === 'answer'
      ? entries.filter((entry) => entry.kind === kind)
      : mostConfirmed(entries, kind),
    ({ ids }) => ids,
  );
  const votesOnCard = entries.reduce((sum, entry) => sum + entry.votes, 0);
  // A field somebody has typed in stays until the text is stored, whoever was faster,
  // also when it is emptied to begin again.
  if (hasDraft && !wantsAnother) setWantsAnother(true);
  const showsForm = hasDraft || (isOpen && (!copy.another || texts.length === 0 || wantsAnother));

  const submit = async (body: string) => {
    setMessage('');
    const known = texts.map((entry) => entry.id);
    const id = await add.mutateAsync({ cardId: draftCard, kind, body });
    setMessage(known.includes(id) ? 'Stand schon da, du hast es bestätigt.' : 'Eingetragen.');
  };

  // Only what the database says counts: somebody else may have confirmed the text
  // meanwhile, and then it stays.
  useEffect(() => {
    if (!leaving) return;
    const entry = entries.find(({ id }) => id === leaving.id);
    if (entry && (leaving.isHidden || entry.isConfirmed)) return; // not read again yet
    setLeaving(null);
    if (entry) return;
    setMessage(
      leaving.isHidden
        ? 'Ausgeblendet. Unter „Alle Fragen“ ganz unten lässt sich der Text wieder einblenden.'
        : 'Gelöscht.',
    );
    // The button is gone, and the focus with it.
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [leaving, entries]);

  // Nothing there and nothing to do: a closed room. Not before it has said what became of the last text.
  if (texts.length === 0 && !isOpen && !showsForm && !leaving && !message) return null;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-semibold focus-visible:ring-0 focus-visible:ring-offset-0"
        >
          {copy.title}
        </h2>
        {kind === 'answer' && texts.length <= ANSWERS_PER_QUESTION && (
          <p className="text-sm tabular-nums text-muted-foreground">
            {texts.length} von {ANSWERS_PER_QUESTION}
          </p>
        )}
      </div>
      {kind === 'answer' && texts.length > ANSWERS_PER_QUESTION && (
        <Callout variant="neutral">
          {texts.length} Antworten sind mehr als üblich. Vielleicht steht eine doppelt da, oder sie
          gehört zu einer anderen Frage.
        </Callout>
      )}
      {texts.length > 0 && (
        <Card>
          <ul className="divide-y">
            {texts.map((entry) => (
              <RecallEntryItem
                key={entry.id}
                roomId={roomId}
                cardId={cardId}
                entry={entry}
                confirmLabel={copy.confirm}
                votesOnCard={votesOnCard}
                isOpen={isOpen}
                isAdmin={isAdmin}
                onLeaving={(isHidden) => {
                  // Emptied first: the same words twice would not be read out again.
                  setMessage('');
                  setLeaving({ id: entry.id, isHidden });
                }}
              />
            ))}
          </ul>
        </Card>
      )}
      {showsForm && (
        // Whoever is in the field already may be about to type, so it stays although
        // somebody else was faster.
        <div onFocus={copy.another ? () => setWantsAnother(true) : undefined}>
          <RecallEntryForm
            place={draftPlace}
            label={copy.label}
            hint={copy.hint}
            submitLabel={copy.submit}
            maxLength={copy.maxLength}
            field={copy.field}
            autoFocus={wantsAnother}
            isOpen={isOpen}
            // This form goes away then. Only answers follow one another.
            focusAfter={copy.another ? headingRef : undefined}
            onSubmit={submit}
            onStored={() => setWantsAnother(false)}
          />
        </div>
      )}
      {isOpen && !showsForm && (
        <Button type="button" variant="ghost" size="sm" onClick={() => setWantsAnother(true)}>
          <Plus aria-hidden="true" />
          {copy.another}
        </Button>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:sr-only">
        {message}
      </p>
    </section>
  );
}
