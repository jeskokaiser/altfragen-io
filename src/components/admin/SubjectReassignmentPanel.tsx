import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Callout, type CalloutProps } from '@/components/ds/Callout';
import { StatTile } from '@/components/ds/StatTile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { countExamQuestions, listQuestionExamNames } from '@/services/QuestionSearchService';
import { fetchUniversities } from '@/services/UniversityService';
import {
  isFinished,
  isStalled,
  summariseSubjectJob,
  type SubjectJob,
  type SubjectJobOutcome,
} from './subjectJob';

interface StartedJob {
  id: string;
  examName: string;
  /** How many questions the form counted before the start. */
  expected: number;
}

const OUTCOMES: Record<SubjectJobOutcome, { variant: CalloutProps['variant']; text: string }> = {
  running: { variant: 'info', text: 'Die Zuordnung läuft …' },
  stalled: { variant: 'warning', text: 'Seit über 10 Minuten kein Fortschritt.' },
  all: { variant: 'success', text: 'Alle Fragen haben ein Fach aus der Liste bekommen.' },
  some: { variant: 'warning', text: 'Nicht alle Fragen konnten zugeordnet werden.' },
  none: { variant: 'danger', text: 'Keine einzige Frage konnte zugeordnet werden.' },
  empty: { variant: 'warning', text: 'Keine passenden Fragen gefunden, es wurde nichts geändert.' },
  failed: { variant: 'danger', text: 'Die Zuordnung ist abgebrochen.' },
};

const formatNumber = (value: number) => value.toLocaleString('de-DE');

const SubjectReassignmentPanel: React.FC = () => {
  const { universityId: ownUniversityId } = useAuth();
  const queryClient = useQueryClient();
  const [chosenUniversityId, setChosenUniversityId] = useState('');
  const [examName, setExamName] = useState('');
  const [onlyWithoutSubject, setOnlyWithoutSubject] = useState(false);
  const [subjects, setSubjects] = useState('');
  const [started, setStarted] = useState<StartedJob | null>(null);

  const universityId = chosenUniversityId || ownUniversityId || '';
  // Another university's questions are hidden from the admin, too, so nobody can count them here.
  const isOwnUniversity = !!universityId && universityId === ownUniversityId;
  const subjectList = subjects
    .split(/[,\n]/)
    // Without the bullets of a pasted list.
    .map((subject) => subject.trim().replace(/^[•◦*–-]\s+/, ''))
    .filter(Boolean);

  const { data: universities, isError: universitiesFailed } = useQuery({
    queryKey: ['universities'],
    queryFn: fetchUniversities,
  });
  const { data: examNames, isError: examNamesFailed } = useQuery({
    queryKey: ['exam-names', 'all'],
    queryFn: listQuestionExamNames,
  });
  const { data: counts, isError: countFailed } = useQuery({
    queryKey: ['exam-question-counts', universityId, examName],
    // Trimmed, as the Edge Function hands the name to the worker.
    queryFn: () => countExamQuestions(universityId, examName.trim()),
    enabled: isOwnUniversity && !!examName,
    staleTime: 0,
  });
  // After a failed count the last one is still there, but no longer to be trusted.
  const hits = countFailed
    ? undefined
    : onlyWithoutSubject
      ? counts?.withoutSubject
      : counts?.total;

  const start = useMutation({
    mutationFn: async (expected: number): Promise<StartedJob> => {
      const { data, error } = await supabase.functions.invoke('reassign-subjects', {
        body: {
          examName,
          universityId,
          onlyNullSubjects: onlyWithoutSubject,
          availableSubjects: subjectList,
        },
      });
      if (error) throw error;
      if (!data?.jobId) throw new Error('reassign-subjects returned no job');
      return { id: data.jobId, examName, expected };
    },
    // The result of the job before must not stand next to the new one.
    onMutate: () => setStarted(null),
    onSuccess: setStarted,
    onError: () => toast.error('Die Zuordnung konnte nicht gestartet werden.'),
  });

  const {
    data: job,
    dataUpdatedAt,
    errorUpdatedAt,
  } = useQuery({
    queryKey: ['subject-job', started?.id],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke<SubjectJob>(
        `reassign-subjects?jobId=${started?.id}`,
        { method: 'GET' },
      );
      if (error) throw error;
      if (!data) throw new Error('reassign-subjects returned no status');
      return { ...data, stalled: isStalled(data, Date.now()) };
    },
    enabled: !!started,
    refetchInterval: ({ state }) =>
      isFinished(state.data) ? false : state.data?.stalled ? 60_000 : 3000,
  });
  // Not `isError`: without any data so far that is false again during each new attempt.
  const statusFailed = errorUpdatedAt > dataUpdatedAt;
  const finished = isFinished(job);
  const isProcessing = start.isPending || (!!started && !finished);
  const canReset = !isProcessing || (!!started && (statusFailed || !!job?.stalled));

  // The job has changed how many questions are without a subject.
  useEffect(() => {
    if (finished) queryClient.invalidateQueries({ queryKey: ['exam-question-counts'] });
  }, [finished, queryClient]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (hits && subjectList.length > 0) start.mutate(hits);
  };

  const resetForm = () => {
    setStarted(null);
    // Letting go of a job that does not answer: what it was about is needed for another try.
    if (isProcessing) return;
    setChosenUniversityId('');
    setExamName('');
    setOnlyWithoutSubject(false);
    setSubjects('');
  };

  const renderHits = () => {
    if (universityId && !isOwnUniversity) {
      return (
        <Callout variant="warning">
          Fragen anderer Unis sind hier nicht sichtbar. Sie lassen sich deshalb weder zählen noch
          neu zuordnen.
        </Callout>
      );
    }
    if (!universityId || !examName) return null;
    if (countFailed) {
      return (
        <Callout variant="danger">
          Die Fragen ließen sich nicht zählen. Bitte lade die Seite neu.
        </Callout>
      );
    }
    if (!counts) return <p className="text-sm text-muted-foreground">Fragen werden gezählt …</p>;
    if (counts.total === 0) {
      return (
        <Callout variant="warning" title="0 Treffer">
          Diese Uni hat keine Fragen aus „{examName}“.
        </Callout>
      );
    }
    if (hits === 0) {
      return (
        <Callout variant="warning" title="0 Treffer">
          Fragen in „{examName}“: {formatNumber(counts.total)}. Alle haben schon ein Fach.
        </Callout>
      );
    }
    const withSubject = counts.total - counts.withoutSubject;
    return (
      <Callout variant="info" title={`Treffer: ${formatNumber(hits ?? 0)}`}>
        {onlyWithoutSubject
          ? `Ohne Fach, von insgesamt ${formatNumber(counts.total)} Fragen in „${examName}“.`
          : withSubject > 0
            ? `Schon mit Fach: ${formatNumber(withSubject)}. Dieses Fach wird überschrieben.`
            : 'Keine davon hat schon ein Fach.'}
      </Callout>
    );
  };

  const renderResult = ({ examName: jobExamName, expected }: StartedJob) => {
    const { outcome, total, processed, assigned, notAssigned, unmatched } = summariseSubjectJob(
      job,
      expected,
    );
    const { variant, text } = OUTCOMES[outcome];

    const renderDetails = () => {
      if (!finished && statusFailed) {
        return 'Der Stand lässt sich gerade nicht abrufen. Der Auftrag kann trotzdem noch laufen.';
      }
      if (outcome === 'stalled') {
        return '„Zurücksetzen“ gibt das Formular frei. Der Auftrag kann trotzdem noch laufen.';
      }
      if (outcome === 'failed') return job?.message && `Meldung des Dienstes: ${job.message}`;
      if ((outcome === 'all' || outcome === 'some') && unmatched === null) {
        return 'Passte die Antwort der KI zu keinem Fach, hat der Dienst das erste Fach der Liste eingetragen. Wie oft, meldet er nicht.';
      }
      return null;
    };

    return (
      <Card>
        <CardHeader>
          <CardTitle>Ergebnis für „{jobExamName}“</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Warnings and errors are an alert by themselves. */}
          <Callout
            variant={variant}
            title={text}
            {...((variant === 'info' || variant === 'success') && { role: 'status' })}
          >
            {renderDetails()}
          </Callout>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <StatTile label="Fragen" value={formatNumber(total)} />
            <StatTile label="Bearbeitet" value={formatNumber(processed)} />
            <StatTile label="Zugeordnet" value={formatNumber(assigned)} tone="success" />
            <StatTile
              label="Nicht zugeordnet"
              value={formatNumber(notAssigned)}
              tone={notAssigned > 0 ? 'warning' : 'default'}
              hint={
                notAssigned > 0 &&
                unmatched !== null &&
                `Kein Fach passte: ${formatNumber(unmatched)}, Fehler: ${formatNumber(notAssigned - unmatched)}`
              }
            />
          </div>
          {total > 0 && (
            <Progress
              aria-label="Fortschritt"
              value={Math.min((processed / total) * 100, 100)}
              className="h-2"
            />
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Fächer neu zuordnen</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {(universitiesFailed || examNamesFailed) && (
              <Callout variant="danger">
                Die Auswahl ließ sich nicht vollständig laden. Bitte lade die Seite neu.
              </Callout>
            )}

            <div className="space-y-2">
              <Label htmlFor="university">Universität</Label>
              <Select
                value={universityId}
                onValueChange={setChosenUniversityId}
                disabled={isProcessing}
              >
                <SelectTrigger id="university">
                  <SelectValue placeholder="Universität auswählen" />
                </SelectTrigger>
                <SelectContent>
                  {universities?.map((university) => (
                    <SelectItem key={university.id} value={university.id}>
                      {university.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="examName">Fragensatz</Label>
              <Select value={examName} onValueChange={setExamName} disabled={isProcessing}>
                <SelectTrigger id="examName">
                  <SelectValue placeholder="Fragensatz auswählen" />
                </SelectTrigger>
                <SelectContent>
                  {examNames?.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="questionFilter">Welche Fragen</Label>
              <Select
                value={onlyWithoutSubject ? 'without-subject' : 'all'}
                onValueChange={(value) => setOnlyWithoutSubject(value === 'without-subject')}
                disabled={isProcessing}
              >
                <SelectTrigger id="questionFilter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Alle Fragen</SelectItem>
                  <SelectItem value="without-subject">Nur Fragen ohne Fach</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {renderHits()}

            <div className="space-y-2">
              <Label htmlFor="subjects">Fächer</Label>
              <Textarea
                id="subjects"
                value={subjects}
                onChange={(event) => setSubjects(event.target.value)}
                placeholder="Anatomie, Biochemie, Physiologie"
                disabled={isProcessing}
                rows={3}
                aria-describedby="subjects-hint"
              />
              <p id="subjects-hint" className="text-sm text-muted-foreground">
                Mit Kommas oder Zeilenumbrüchen trennen. Die KI ordnet jeder Frage das passendste
                Fach aus dieser Liste zu. Erkannte Fächer: {subjectList.length}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={isProcessing || !hits || subjectList.length === 0}>
                {isProcessing && <Loader2 aria-hidden="true" className="animate-spin" />}
                {isProcessing ? 'Zuordnung läuft …' : 'Zuordnung starten'}
              </Button>
              <Button type="button" variant="outline" onClick={resetForm} disabled={!canReset}>
                Zurücksetzen
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {started && renderResult(started)}
    </div>
  );
};

export default SubjectReassignmentPanel;
