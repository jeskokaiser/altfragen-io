import { useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Callout } from '@/components/ds/Callout';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { useHasCome, useRecallRooms, useSaveRecallRoom } from '@/hooks/useRecallRoom';
import { listExamNameCounts } from '@/services/UpcomingExamService';
import type { RecallRoom, Semester } from '@/types/RecallRoom';
import { roomTitle, semesterLabel, semesterOf, semestersAround } from '@/utils/recallRooms';

/** What the form holds: a room, but with the time as its field writes it, without a time zone. */
type Draft = RecallRoom;

// The id belongs to the draft, so that sending it again never makes a second room.
const newDraft = (): Draft => ({
  id: crypto.randomUUID(),
  examName: '',
  ...semesterOf(new Date()),
  opensAt: '',
});
const toDraft = (room: RecallRoom): Draft => ({
  ...room,
  opensAt: format(new Date(room.opensAt), "yyyy-MM-dd'T'HH:mm"),
});

const errorText = (error: unknown) => {
  switch ((error as { code?: string } | null)?.code) {
    case '23505':
      return 'Für diesen Fragensatz gibt es in diesem Semester schon einen Raum.';
    case '23514':
      return 'Der Name des Fragensatzes ist zu lang, höchstens 200 Zeichen gehen.';
    case '42501':
      return 'Das darf nur ein Admin mit Uni und bestätigter E-Mail-Adresse.';
    default:
      return 'Das hat nicht geklappt. Prüfe deine Verbindung und versuche es noch einmal.';
  }
};

const copyLink = async (room: RecallRoom) => {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}/recall/${room.id}`);
    toast.success('Link kopiert');
  } catch {
    toast.error('Kopieren geht hier nicht. Öffne den Raum und kopiere seine Adresse.');
  }
};

function RoomRow({
  room,
  isSaving,
  onEdit,
}: {
  room: RecallRoom;
  isSaving: boolean;
  onEdit: () => void;
}) {
  const isOpen = useHasCome(room.opensAt);
  const title = roomTitle(room);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/recall/${room.id}`}
            className="break-words font-semibold underline-offset-4 hover:underline"
          >
            {title}
          </Link>
          <Badge variant={isOpen ? 'success' : 'secondary'}>
            {isOpen ? 'Offen' : 'Geschlossen'}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {isOpen ? 'Offen seit' : 'Öffnet am'}{' '}
          {format(new Date(room.opensAt), "d. MMMM yyyy, HH:mm 'Uhr'", { locale: de })}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-label={`Link kopieren: ${title}`}
          onClick={() => void copyLink(room)}
        >
          Link kopieren
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Ändern: ${title}`}
          disabled={isSaving}
          onClick={onEdit}
        >
          Ändern
        </Button>
      </div>
    </li>
  );
}

/**
 * Where an admin creates the room for an exam and says when it opens. Nobody can delete
 * one, so everything about it can be changed, and moving the time closes it again.
 */
export function RecallRoomPanel() {
  const { universityId } = useAuth();
  const [draft, setDraft] = useState(newDraft);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { data: rooms, isError, refetch } = useRecallRooms();
  const save = useSaveRecallRoom();
  const { data: examNames, isError: examNamesFailed } = useQuery({
    // The same key and the same rows as the dialog that links question sets to an exam.
    queryKey: ['exam-names', 'university', universityId],
    queryFn: () =>
      universityId ? listExamNameCounts({ visibility: 'university', universityId }) : [],
    select: (sets) => sets.map(({ exam_name }) => exam_name),
    enabled: !!universityId,
  });

  // Not from which button somebody came: one that failed may be stored all the same.
  const isChange = !!rooms?.some((room) => room.id === draft.id);
  const change = (changes: Partial<Draft>) => setDraft((before) => ({ ...before, ...changes }));
  /** The button somebody has pressed for it goes away or is far below, so the title takes over. */
  const start = (next: Draft, focus?: FocusOptions) => {
    save.reset();
    flushSync(() => setDraft(next));
    titleRef.current?.focus(focus);
  };

  // What the room has already must be there to choose, however old it is.
  const nameChoices = [...new Set([...(examNames ?? []), draft.examName])].filter(Boolean);
  const semesters = new Map<string, Semester>(
    [...semestersAround(new Date()), draft].map(({ examSemester, examYear }) => [
      `${examSemester} ${examYear}`,
      { examSemester, examYear },
    ]),
  );

  const semesterOfTime = draft.opensAt ? semesterOf(new Date(draft.opensAt)) : draft;
  const isOtherSemester = semesterLabel(semesterOfTime) !== semesterLabel(draft);

  const saved = rooms?.find((room) => room.id === draft.id);
  const isClosing =
    !!saved &&
    Date.parse(saved.opensAt) <= Date.now() &&
    new Date(draft.opensAt).getTime() > Date.now();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const room = { ...draft, opensAt: new Date(draft.opensAt).toISOString() };
    save.mutate(room, {
      onSuccess: () => {
        toast.success(`Gespeichert: ${roomTitle(room)}`);
        start(newDraft(), { preventScroll: true });
      },
    });
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle ref={titleRef} tabIndex={-1} className="scroll-mt-24 focus:outline-none">
            {isChange ? 'Raum ändern' : 'Raum für ein Gedächtnisprotokoll'}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <p className="max-w-prose text-sm text-muted-foreground">
              Im Raum schreiben alle, die eine Klausur geschrieben haben, gemeinsam auf, was sie
              noch wissen. Sobald es ihn gibt, können ihn alle Mitglieder deiner Uni mit bestätigter
              E-Mail-Adresse sehen. Löschen lässt er sich nicht.
            </p>
            {examNamesFailed && (
              <Callout variant="danger">
                Die Fragensätze ließen sich nicht laden. Bitte lade die Seite neu.
              </Callout>
            )}

            <div className="space-y-2">
              <Label htmlFor="recall-exam-name">Fragensatz</Label>
              <Select
                value={draft.examName}
                // In a form it reports '' while it does not know the value yet.
                onValueChange={(examName) => examName && change({ examName })}
                disabled={save.isPending}
              >
                <SelectTrigger id="recall-exam-name" aria-describedby="recall-exam-name-hint">
                  <SelectValue placeholder="Fragensatz auswählen" />
                </SelectTrigger>
                <SelectContent>
                  {nameChoices.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="recall-exam-name-hint" className="text-sm text-muted-foreground">
                Wer eine Prüfung mit diesem Fragensatz und einem Datum in diesem Semester angelegt
                hat, findet den Raum ab dem Tag der Öffnung auf dem Dashboard.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="recall-semester">Semester</Label>
              <Select
                value={`${draft.examSemester} ${draft.examYear}`}
                onValueChange={(key) => change(semesters.get(key) ?? {})}
                disabled={save.isPending}
              >
                <SelectTrigger id="recall-semester">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[...semesters].map(([key, semester]) => (
                    <SelectItem key={key} value={key}>
                      {semesterLabel(semester)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="recall-opens-at">Ende des letzten Durchgangs</Label>
              <Input
                id="recall-opens-at"
                type="datetime-local"
                required
                min="2026-01-01T00:00"
                max="2099-12-31T23:59"
                value={draft.opensAt}
                onChange={(event) => change({ opensAt: event.target.value })}
                disabled={save.isPending}
                aria-describedby="recall-opens-at-hint"
              />
              <p id="recall-opens-at-hint" className="text-sm text-muted-foreground">
                Vorher kann niemand etwas eintragen. Um einen offenen Raum wieder zu schließen,
                verschiebe diesen Zeitpunkt nach hinten.
              </p>
            </div>

            {isOtherSemester && (
              <Callout variant="warning">
                Dieser Zeitpunkt liegt im {semesterLabel(semesterOfTime)}, gewählt ist{' '}
                {semesterLabel(draft)}. Der Raum erscheint nur bei Prüfungen mit einem Datum im
                gewählten Semester.
              </Callout>
            )}
            {isClosing && (
              <Callout variant="warning">
                Damit schließt du den Raum bis zu diesem Zeitpunkt. So lange kann niemand etwas
                eintragen, und es kommt nichts daraus in den Fragensatz. Was schon dort ist, bleibt
                dort.
              </Callout>
            )}
            {save.isError && <Callout variant="danger">{errorText(save.error)}</Callout>}

            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={save.isPending || !draft.examName || !draft.opensAt || !rooms}
              >
                {save.isPending && <Loader2 aria-hidden="true" className="animate-spin" />}
                {isChange ? 'Änderung speichern' : 'Raum anlegen'}
              </Button>
              {isChange && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => start(newDraft())}
                >
                  Abbrechen
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Räume deiner Uni</CardTitle>
        </CardHeader>
        <CardContent>
          {rooms?.length ? (
            <ul className="divide-y rounded-lg border">
              {rooms.map((room) => (
                <RoomRow
                  key={room.id}
                  room={room}
                  isSaving={save.isPending}
                  onEdit={() => start(toDraft(room))}
                />
              ))}
            </ul>
          ) : rooms ? (
            <EmptyState title="Noch kein Raum" />
          ) : isError ? (
            <ErrorState onRetry={() => void refetch()} />
          ) : (
            <LoadingState variant="skeleton" />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
