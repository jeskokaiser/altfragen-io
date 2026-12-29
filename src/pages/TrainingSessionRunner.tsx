import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useTrainingSession } from '@/hooks/useTrainingSessions';
import { fetchQuestionDetails } from '@/services/DatabaseService';
import { Question } from '@/types/Question';
import { AnswerState } from '@/types/Answer';
import QuestionDisplayWithAI from '@/components/training/QuestionDisplayWithAI';
import { TrainingSessionService } from '@/services/TrainingSessionService';
import { saveSessionAnswer, sendAnswers, waitingAnswers } from '@/services/answerOutbox';
import { useQueryClient } from '@tanstack/react-query';

/** How long leaving the session waits for the last answer, which the analysis needs. */
const LAST_ANSWER_MS = 3000;

/** The first and the last answer to a question, as the question display restores them. */
const answerState = (
  first: string | null | undefined,
  last: string,
  viewedSolution: boolean,
  isFirstAttempt: boolean,
): AnswerState => ({
  value: last,
  isFirstAttempt,
  viewedSolution,
  attempts: first && first !== last ? [first, last] : [last],
  originalAnswer: first || undefined,
});

/** The state after one more answer. */
const withAnswer = (before: AnswerState | undefined, answer: string): AnswerState =>
  answerState(
    before ? (before.originalAnswer ?? before.value) : answer,
    answer,
    answer === 'solution_viewed',
    !before,
  );

const TrainingSessionRunnerPage: React.FC = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { session, isLoading, setIndex, setStatus } = useTrainingSession(sessionId, user?.id);

  const [questions, setQuestions] = useState<Question[]>([]);
  // Where the user has moved to: from then on this leads the stored index.
  const [moved, setMoved] = useState<{ sessionId: string; index: number } | null>(null);
  const [questionProgress, setQuestionProgress] = useState<Map<string, AnswerState>>(new Map());
  // Answers of this visit. They join `questionProgress` with the next step: while
  // the question is open, its display knows them better.
  const answeredHere = useRef(new Map<string, AnswerState>());

  const currentIndex =
    moved && moved.sessionId === session?.id ? moved.index : (session?.current_index ?? 0);
  const totalQuestions = session?.total_questions ?? 0;
  const questionIds = session?.question_ids ?? [];

  const loadQuestions = async (ids: string[]) => {
    if (!ids.length) return;
    const loaded = await fetchQuestionDetails(ids);
    setQuestions((prev) => {
      const byId = new Map([...prev, ...loaded].map((q) => [q.id, q]));
      // Keep session order
      return questionIds.map((id) => byId.get(id)).filter(Boolean) as Question[];
    });
  };

  // Only when the list itself changes: a step or a new status must not load every
  // question again. TanStack Query keeps the array's identity while it is equal.
  useEffect(() => {
    loadQuestions(questionIds);
  }, [session?.id, session?.question_ids]);

  // A failed batch leaves a gap in the list, so the next step tries those again.
  const loadMissingQuestions = () => {
    const present = new Set(questions.map((q) => q.id));
    loadQuestions(questionIds.filter((id) => !present.has(id)));
  };

  const currentQuestion = useMemo(() => questions[currentIndex], [questions, currentIndex]);

  // Fetch progress for current question
  useEffect(() => {
    const loadProgress = async () => {
      if (!session || !user || !currentQuestion) return;

      // Skip if we already have progress for this question
      if (questionProgress.has(currentQuestion.id)) return;

      try {
        const progress = await TrainingSessionService.getQuestionProgress({
          sessionId: session.id,
          userId: user.id,
          questionId: currentQuestion.id,
        });

        const last = progress?.last_answer || progress?.initial_answer;
        let state = last
          ? answerState(
              progress.initial_answer,
              last,
              progress.viewed_solution || false,
              progress.attempts_count === 1,
            )
          : undefined;

        // Answered while this was loading: only the first answer is still news.
        const here = answeredHere.current.get(currentQuestion.id);
        if (here) {
          if (state) {
            const first = state.originalAnswer ?? state.value;
            answeredHere.current.set(
              currentQuestion.id,
              answerState(first, here.value, here.viewedSolution, false),
            );
          }
          return;
        }

        // An earlier visit may have left answers that are still on their way.
        for (const { answer } of waitingAnswers(session.id, currentQuestion.id)) {
          state = withAnswer(state, answer);
        }
        if (state) {
          const loaded = state;
          setQuestionProgress((prev) => new Map(prev).set(currentQuestion.id, loaded));
        }
      } catch (error) {
        console.error('Error loading question progress:', error);
      }
    };

    loadProgress();
  }, [session?.id, user?.id, currentQuestion?.id]);

  const goTo = (index: number) => {
    // Update UI immediately
    setMoved({ sessionId: session.id, index });
    setQuestionProgress((prev) => new Map([...prev, ...answeredHere.current]));
    // Sync to database in background
    setIndex(index).catch((error) => {
      console.error('Error updating session index:', error);
    });
    loadMissingQuestions();
  };

  const lastAnswerSent = () =>
    Promise.race([sendAnswers(), new Promise((resolve) => setTimeout(resolve, LAST_ANSWER_MS))]);

  const handleNext = async () => {
    if (!session) return;
    const nextIndex = currentIndex + 1;
    if (nextIndex >= (session.total_questions || 0)) {
      // Update status to completed and wait for it to finish
      try {
        await Promise.all([setStatus('completed'), lastAnswerSent()]);
        // Invalidate all relevant query keys to ensure analytics page shows fresh data
        if (sessionId) {
          queryClient.invalidateQueries({ queryKey: ['training-session', sessionId] });
          queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, user?.id] });
          queryClient.invalidateQueries({ queryKey: ['session-questions', sessionId] });
          queryClient.invalidateQueries({ queryKey: ['session-progress', sessionId] });
        }
        // Navigate to session analytics page
        navigate(`/training/session/${sessionId}/analytics`);
      } catch (error) {
        console.error('Error updating session status:', error);
        // Still navigate even if status update fails
        navigate(`/training/session/${sessionId}/analytics`);
      }
      return;
    }
    goTo(nextIndex);
  };

  const handlePrevious = async () => {
    if (!session) return;
    goTo(Math.max(0, currentIndex - 1));
  };

  const handleQuit = async () => {
    try {
      await Promise.all([setStatus('paused'), lastAnswerSent()]);
      // Invalidate all relevant query keys to ensure analytics page shows fresh data
      if (sessionId) {
        queryClient.invalidateQueries({ queryKey: ['training-session', sessionId] });
        queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, user?.id] });
        queryClient.invalidateQueries({ queryKey: ['session-questions', sessionId] });
        queryClient.invalidateQueries({ queryKey: ['session-progress', sessionId] });
      }
      navigate(`/training/session/${sessionId}/analytics`);
    } catch (error) {
      console.error('Error updating session status:', error);
      // Still navigate even if status update fails
      navigate(`/training/session/${sessionId}/analytics`);
    }
  };

  // Only notes the answer for going back to the question. onSessionRecordAttempt saves it.
  const handleAnswer = (answer: string) => {
    if (!currentQuestion) return;
    const before =
      answeredHere.current.get(currentQuestion.id) ?? questionProgress.get(currentQuestion.id);
    answeredHere.current.set(currentQuestion.id, withAnswer(before, answer));
  };

  // Nothing loads the edited question again, so going back to it needs the new version here.
  const handleQuestionUpdate = (updatedQuestion: Question) => {
    // Merged, because the saved version comes without the answer statistics.
    setQuestions((prev) =>
      prev.map((q) => (q.id === updatedQuestion.id ? { ...q, ...updatedQuestion } : q)),
    );
  };

  if (isLoading || !session) {
    return <div className="flex items-center justify-center min-h-[50vh]">Lade Session…</div>;
  }

  if (!currentQuestion) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">Keine Frage gefunden.</div>
    );
  }

  const currentAnswerState = currentQuestion ? questionProgress.get(currentQuestion.id) : undefined;

  return (
    <div className="min-h-dvh bg-background pt-2">
      <div className="py-8">
        <QuestionDisplayWithAI
          questionData={currentQuestion}
          totalQuestions={totalQuestions}
          currentIndex={currentIndex}
          onNext={handleNext}
          onPrevious={handlePrevious}
          onAnswer={handleAnswer}
          userAnswerState={currentAnswerState}
          onQuit={handleQuit}
          onQuestionUpdate={handleQuestionUpdate}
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

export default TrainingSessionRunnerPage;
