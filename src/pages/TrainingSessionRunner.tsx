import React, { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useSessionQuestions, type Target } from '@/hooks/useSessionQuestions';
import { useTrainingSession } from '@/hooks/useTrainingSessions';
import { AnswerState } from '@/types/Answer';
import { Button } from '@/components/ui/button';
import { ErrorState, LoadingState } from '@/components/ds/States';
import QuestionDisplayWithAI from '@/components/training/QuestionDisplayWithAI';
import { saveSessionAnswer, sendAnswers } from '@/services/answerOutbox';
import { withAnswer } from '@/services/sessionQuestions';
import { useQueryClient } from '@tanstack/react-query';

/** How long leaving the session waits for its status and the last answer to be stored. */
const LONGEST_GOODBYE_MS = 3000;

const TrainingSessionRunner: React.FC = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { session, isLoading, setIndex, setStatus } = useTrainingSession(sessionId, user?.id);

  // Where the user has moved to: from then on this leads the stored index.
  const [moved, setMoved] = useState<(Target & { from: number }) | null>(null);
  // Answers of this visit. They lead what was loaded with the questions.
  const [given, setGiven] = useState(new Map<string, AnswerState>());
  // Answered since the last step. While such a question is open, its display knows
  // the answers better, and would restore ours when the question is edited.
  const [justAnswered, setJustAnswered] = useState(new Set<string>());
  const [isLeaving, setIsLeaving] = useState(false);

  const totalQuestions = session?.total_questions ?? 0;
  const { position, entry, hasFailed, retry, seek, updateQuestion } = useSessionQuestions(
    session?.id,
    user?.id,
    totalQuestions,
    moved ?? { index: session?.current_index ?? 0, step: 1 },
  );
  const currentQuestion = entry?.question;

  const goTo = (index: number, step: Target['step']) => {
    // Update UI immediately
    setMoved({ index, step, from: position });
    setJustAnswered(new Set());
    // Sync to database in background
    setIndex(index).catch((error) => {
      console.error('Error updating session index:', error);
    });
  };

  const leave = async (status: 'paused' | 'completed') => {
    setIsLeaving(true);
    try {
      // The analysis shows both. Without a connection they follow later.
      await Promise.race([
        Promise.all([setStatus(status), sendAnswers()]),
        new Promise((resolve) => setTimeout(resolve, LONGEST_GOODBYE_MS)),
      ]);
      // Invalidate all relevant query keys to ensure analytics page shows fresh data
      if (sessionId) {
        queryClient.invalidateQueries({ queryKey: ['training-session', sessionId] });
        queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, user?.id] });
        queryClient.invalidateQueries({ queryKey: ['session-questions', sessionId] });
        queryClient.invalidateQueries({ queryKey: ['session-progress', sessionId] });
      }
    } catch (error) {
      // Still navigate even if status update fails
      console.error('Error updating session status:', error);
    }
    navigate(`/training/session/${sessionId}/analytics`);
  };

  const handleNext = () => {
    const next = seek(position + 1, 1);
    if (next === null) {
      leave('completed');
    } else {
      goTo(next, 1);
    }
  };

  const handlePrevious = () => {
    const previous = seek(position - 1, -1);
    if (previous !== null) goTo(previous, -1);
  };

  // Only notes the answer for going back to the question. onSessionRecordAttempt saves it.
  const handleAnswer = (answer: string) => {
    const { id } = currentQuestion;
    setGiven((prev) => new Map(prev).set(id, withAnswer(prev.get(id) ?? entry.answer, answer)));
    setJustAnswered((prev) => new Set(prev).add(id));
  };

  if (isLoading || !session) {
    return <div className="flex items-center justify-center min-h-[50vh]">Lade Session…</div>;
  }

  // The display has already cleared the last question, which could be answered again.
  if (isLeaving) return <LoadingState label="Session wird gespeichert …" />;

  if (position === null) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">Keine Frage gefunden.</div>
    );
  }

  if (!currentQuestion) {
    return (
      <div className="mx-auto max-w-reading px-4 py-8">
        {hasFailed ? (
          <ErrorState title="Die Frage konnte nicht geladen werden." onRetry={retry} />
        ) : (
          <LoadingState label="Frage wird geladen …" />
        )}
        {/* Without a connection this can take long, and must not be a dead end. */}
        <div className="mt-4 flex justify-center gap-2">
          {moved && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => goTo(moved.from, moved.step === 1 ? -1 : 1)}
            >
              Zurück zu Frage {moved.from + 1}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => leave('paused')}>
            Unterbrechen
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-background pt-2">
      <div className="py-8">
        <QuestionDisplayWithAI
          questionData={currentQuestion}
          totalQuestions={totalQuestions}
          currentIndex={position}
          onNext={handleNext}
          onPrevious={handlePrevious}
          onAnswer={handleAnswer}
          userAnswerState={
            justAnswered.has(currentQuestion.id)
              ? undefined
              : (given.get(currentQuestion.id) ?? entry.answer)
          }
          onQuit={() => leave('paused')}
          onQuestionUpdate={updateQuestion}
          focusOnMount={moved !== null}
          onSessionRecordAttempt={async (answer, isCorrect, _viewedSolution, isFirstAttempt) => {
            if (!session || !user || !currentQuestion) return;

            // Safety check: if isCorrect is not explicitly provided, calculate it
            // This prevents TypeError if correctAnswer is null/undefined
            const finalIsCorrect =
              isCorrect ??
              (currentQuestion.correctAnswer
                ? currentQuestion.correctAnswer.toUpperCase().startsWith(answer.toUpperCase())
                : false);

            saveSessionAnswer({
              sessionId: session.id,
              userId: user.id,
              questionId: currentQuestion.id,
              answer,
              isCorrect: finalIsCorrect,
              isFirstAttempt: isFirstAttempt ?? false,
            });
          }}
        />
      </div>
    </div>
  );
};

/** Every session starts from scratch: nothing of one may show up in the next. */
const TrainingSessionRunnerPage: React.FC = () => {
  const { sessionId } = useParams();
  return <TrainingSessionRunner key={sessionId} />;
};

export default TrainingSessionRunnerPage;
