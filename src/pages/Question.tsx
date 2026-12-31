import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Page, PageHeader } from '@/components/ds/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ds/States';
import QuestionImage from '@/components/questions/QuestionImage';
import EditQuestionModal from '@/components/training/EditQuestionModal';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { fetchQuestion } from '@/services/DatabaseService';
import type { Question } from '@/types/Question';
import { semesterLabel } from '@/utils/recallRooms';

/** Which set it is in: "E3, WS 2026/27". */
const whereItIs = ({ exam_name, semester, year }: Question) =>
  [exam_name, semester && year && semesterLabel({ examSemester: semester, examYear: year })]
    .filter(Boolean)
    .join(', ');

function QuestionCard({ question }: { question: Question }) {
  const options = [
    ['A', question.optionA],
    ['B', question.optionB],
    ['C', question.optionC],
    ['D', question.optionD],
    ['E', question.optionE],
  ].filter(([, text]) => text);
  return (
    <Card>
      <CardContent className="space-y-4 p-4 md:p-6">
        <p className="whitespace-pre-wrap break-words font-semibold">{question.question}</p>
        {question.image_key && (
          <QuestionImage
            key={question.image_key}
            imageKey={question.image_key}
            alt={question.show_image_after_answer ? 'Bild zur Lösung' : 'Bild zur Frage'}
          />
        )}
        <ul className="space-y-2">
          {options.map(([letter, text]) => (
            <li key={letter} className="flex gap-2">
              <span className="font-semibold">{letter}</span>
              <span className="min-w-0 whitespace-pre-wrap break-words">{text}</span>
            </li>
          ))}
        </ul>
        <p>
          <span className="font-semibold">Richtige Antwort:</span>{' '}
          {question.correctAnswer || 'noch offen'}
        </p>
        {question.solution_image_key && (
          <QuestionImage
            key={question.solution_image_key}
            imageKey={question.solution_image_key}
            alt="Bild zur Lösung"
          />
        )}
        {question.comment && (
          <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
            {question.comment}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** One question with its solution, to look at and to correct. Not for training. */
const QuestionPage = () => {
  const { questionId = '' } = useParams();
  const { user, universityId } = useAuth();
  const from: unknown = useLocation().state?.from;
  const queryClient = useQueryClient();
  // As it was when the dialog was opened: a newer one would replace what is typed there.
  const [edited, setEdited] = useState<Question | null>(null);
  const queryKey = ['question', user?.id, questionId];
  const {
    data: question,
    isError,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: () => fetchQuestion(questionId),
    enabled: !!user,
    staleTime: 0,
    // Without a connection it fails after its tries. By default it would wait in silence.
    networkMode: 'always',
  });
  const [isOpening, setIsOpening] = useState(false);
  /** With the question as it is now: the dialog writes back every text it has got. */
  const edit = async () => {
    if (isOpening) return;
    setIsOpening(true);
    const { data: current, isError: hasFailed } = await refetch();
    setIsOpening(false);
    if (hasFailed) toast.error('Das hat nicht geklappt. Prüfe deine Verbindung.');
    else if (current) setEdited(current);
  };
  // As the database allows it. An admin of another university can do more, but not here.
  const canEdit =
    !!question &&
    (question.user_id === user?.id ||
      (question.visibility === 'university' && question.university_id === universityId));

  return (
    <Page width="reading">
      {typeof from === 'string' && (
        <Button asChild variant="ghost" size="sm" className="-ml-3 mb-2">
          <Link to={from}>
            <ArrowLeft aria-hidden="true" />
            Zurück zum Gedächtnisprotokoll
          </Link>
        </Button>
      )}
      <PageHeader
        eyebrow={question && whereItIs(question)}
        title="Frage"
        actions={
          canEdit && (
            <Button type="button" variant="outline" onClick={edit}>
              <Pencil aria-hidden="true" />
              {isOpening ? 'Wird geladen …' : 'Bearbeiten'}
            </Button>
          )
        }
      />
      {question ? (
        <QuestionCard question={question} />
      ) : question === null ? (
        <EmptyState
          title="Diese Frage gibt es nicht"
          description="Vielleicht wurde sie gelöscht, oder sie gehört zu einer anderen Uni."
        />
      ) : isError ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : (
        <LoadingState />
      )}
      {edited && (
        <EditQuestionModal
          question={edited}
          isOpen
          onClose={() => setEdited(null)}
          onQuestionUpdated={(updated) =>
            queryClient.setQueryData<Question | null>(queryKey, updated)
          }
        />
      )}
    </Page>
  );
};

export default QuestionPage;
