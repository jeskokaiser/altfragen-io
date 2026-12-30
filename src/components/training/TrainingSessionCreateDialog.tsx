import React, { useMemo, useRef, useState, useEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { retryUnlessRefused, useTrainingSessions } from '@/hooks/useTrainingSessions';
import { sessionChoicesQuery } from '@/hooks/sessionChoicesQuery';
import { ErrorState, LoadingState } from '@/components/ds/States';
import {
  countSessionQuestions,
  pickSessionQuestions,
  type SessionFilters,
} from '@/services/sessionSelection';
import { toSessionFilters, toSessionOrder } from '@/utils/sessionFilters';
import FilterForm, { FilterFormRef } from './FilterForm';
import { FormValues } from './types/FormValues';
import { MAX_SESSION_TITLE_LENGTH, type CreateTrainingSessionInput } from '@/types/TrainingSession';
import { toast } from 'sonner';

interface TrainingSessionCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  examNames?: string[]; // the question sets to choose from, all of them if left out
  defaultTitle?: string;
  onCreated?: (sessionId: string) => void;
  context?: Record<string, unknown>; // extra metadata to embed in filter_settings (e.g., { source: 'exam', examId })
}

const TrainingSessionCreateDialog: React.FC<TrainingSessionCreateDialogProps> = ({
  open,
  onOpenChange,
  examNames: offeredNames,
  defaultTitle,
  onCreated,
  context,
}) => {
  const { user } = useAuth();
  const { createSession } = useTrainingSessions(user?.id);
  const [title, setTitle] = useState(defaultTitle || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const formRef = useRef<FilterFormRef>(null);
  // 'all' or one exam_name ("B1", "C2" ...): the question set a user picks before the filters
  const [examName, setExamName] = useState('all');
  // The form as the count below uses it, null while the user is changing it.
  const [values, setValues] = useState<FormValues | null>(null);

  const choicesQuery = useQuery({
    ...sessionChoicesQuery(user?.id ?? '', offeredNames),
    enabled: open && !!user?.id,
  });
  const choices = useMemo(() => choicesQuery.data ?? [], [choicesQuery.data]);
  const choicesFailed = !choicesQuery.data && choicesQuery.isError && !choicesQuery.isFetching;
  const totalQuestions = choices.reduce((sum, choice) => sum + choice.questions, 0);

  const examNames = useMemo(
    () =>
      choices
        .map((choice) => choice.examName)
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'de', { numeric: true })),
    [choices],
  );
  const { subjects, years } = useMemo(() => {
    const chosen = choices.filter((choice) => examName === 'all' || choice.examName === examName);
    return {
      subjects: [...new Set(chosen.flatMap((choice) => choice.subjects))],
      years: [...new Set(chosen.flatMap((choice) => choice.years))],
    };
  }, [choices, examName]);

  const filtersFor = (formValues: FormValues): SessionFilters =>
    toSessionFilters(formValues, years, examName === 'all' ? offeredNames : [examName]);

  const countFilters = values && filtersFor(values);
  const countQuery = useQuery({
    queryKey: ['session-question-count', user?.id, countFilters],
    queryFn: () => countSessionQuestions(countFilters ?? {}),
    enabled: open && !!user?.id && !!countFilters,
    // Every answer can change it.
    staleTime: 0,
    networkMode: 'always',
  });
  const questionCount =
    values && countQuery.data !== undefined && !countQuery.isError
      ? Math.min(countQuery.data, values.questionCount)
      : null;

  const pickQuestions = useMutation({
    mutationFn: pickSessionQuestions,
    // It only reads. Without a connection it fails after these tries instead of waiting.
    retry: retryUnlessRefused,
    networkMode: 'always',
  });

  const chooseExamName = (name: string) => {
    setExamName(name);
    // They belong to the form that goes now.
    setValues(null);
  };

  // Update title when defaultTitle changes or dialog opens
  useEffect(() => {
    if (open && defaultTitle) {
      setTitle(defaultTitle.slice(0, MAX_SESSION_TITLE_LENGTH));
    }
  }, [open, defaultTitle]);

  // The session sent last, until it is confirmed. It may be stored although the reply
  // got lost, so the next click sends the same one again, with its id and questions.
  const unconfirmedRef = useRef<CreateTrainingSessionInput | null>(null);

  // Changes when the dialog closes, also by leaving the page.
  const visitRef = useRef(0);

  useEffect(() => {
    if (open) setExamName('all');
    return () => {
      visitRef.current += 1;
      // The user may delete it now, and sending it again would bring it back.
      unconfirmedRef.current = null;
    };
  }, [open]);

  const handleCreate = async () => {
    if (!user?.id) return;
    if (!formRef.current) return;
    const visit = visitRef.current;
    setIsSubmitting(true);
    let session = unconfirmedRef.current;
    try {
      const formValues = formRef.current.getValues();
      const filterSettings = {
        ...formValues,
        ...(examName !== 'all' ? { examName } : {}),
        ...(context || {}),
      };

      if (
        !session ||
        JSON.stringify([session.title, session.filter_settings]) !==
          JSON.stringify([title, filterSettings])
      ) {
        const questionIds = await pickQuestions.mutateAsync({
          filters: filtersFor(formValues),
          order: toSessionOrder(formValues),
          count: formValues.questionCount,
        });
        if (visitRef.current !== visit) return;
        if (questionIds.length === 0) {
          toast.error('Keine Fragen gefunden, die den Filterkriterien entsprechen.');
          return;
        }
        session = {
          id: crypto.randomUUID(),
          title,
          filter_settings: filterSettings,
          question_ids: questionIds,
        };
        unconfirmedRef.current = session;
      }
      await createSession(session);

      toast.success('Session erstellt');
      // Closed while it was on its way: the user has gone on with something else.
      if (visitRef.current !== visit) return;
      onOpenChange(false);
      onCreated?.(session.id);
    } catch (e) {
      console.error(e);
      // Closed before there was a session to create: nobody waits for it any more.
      if (!session && visitRef.current !== visit) return;
      toast.error('Fehler beim Erstellen der Session');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Neue Trainings-Session</DialogTitle>
          <DialogDescription>
            Wähle Filter aus und speichere sie als Session, die du jederzeit fortsetzen kannst.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 overflow-y-auto pr-2">
          <div className="space-y-2">
            <Label htmlFor="title">Titel</Label>
            <Input
              id="title"
              value={title}
              maxLength={MAX_SESSION_TITLE_LENGTH}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="z. B. Innere Medizin – Falsch beantwortete"
            />
          </div>

          {choicesFailed ? (
            <ErrorState
              title="Die Fragensätze konnten nicht geladen werden."
              onRetry={() => void choicesQuery.refetch()}
            />
          ) : !choicesQuery.data ? (
            <LoadingState variant="skeleton" label="Fragensätze werden geladen …" />
          ) : (
            <>
              {examNames.length > 1 && (
                <div className="space-y-2">
                  <Label htmlFor="exam-name">Fragensatz</Label>
                  <Select value={examName} onValueChange={chooseExamName}>
                    <SelectTrigger id="exam-name">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">
                        Alle Fragensätze ({totalQuestions.toLocaleString('de-DE')} Fragen)
                      </SelectItem>
                      {examNames.map((name) => (
                        <SelectItem key={name} value={name}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <FilterForm
                // remount per question set so the year range starts at that set's years
                key={examName}
                ref={formRef}
                subjects={subjects}
                years={years}
                onSubmit={() => {}}
                onChange={setValues}
              />
            </>
          )}
        </div>

        <div className="flex justify-between items-center pt-4 border-t mt-4">
          <div className="text-sm text-muted-foreground">
            {choicesFailed ? null : !values || countQuery.isFetching ? (
              <span>Berechne...</span>
            ) : questionCount !== null ? (
              <span>
                {questionCount} {questionCount === 1 ? 'Frage' : 'Fragen'} werden in dieser Session
                sein
              </span>
            ) : (
              <span>Wähle Filter aus, um die Anzahl zu sehen</span>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
              Abbrechen
            </Button>
            <Button onClick={handleCreate} disabled={isSubmitting || !choicesQuery.data}>
              Session erstellen
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default TrainingSessionCreateDialog;
