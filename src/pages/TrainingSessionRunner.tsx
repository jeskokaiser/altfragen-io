import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useTrainingSession } from '@/hooks/useTrainingSessions';
import { fetchQuestionDetails } from '@/services/DatabaseService';
import { Question } from '@/types/Question';
import { AnswerState } from '@/types/Answer';
import QuestionDisplayWithAI from '@/components/training/QuestionDisplayWithAI';
import { TrainingSessionService } from '@/services/TrainingSessionService';
import { useQueryClient } from '@tanstack/react-query';

const TrainingSessionRunnerPage: React.FC = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { session, isLoading, setIndex, setStatus } = useTrainingSession(sessionId, user?.id);

  const [questions, setQuestions] = useState<Question[]>([]);
  const [localCurrentIndex, setLocalCurrentIndex] = useState<number | null>(null);
  // The session the user has moved in: from then on the local index leads the stored one.
  const movedInSession = useRef<string | null>(null);
  const [questionProgress, setQuestionProgress] = useState<Map<string, AnswerState>>(new Map());

  // Use local index if set, otherwise fall back to session index
  const currentIndex = localCurrentIndex ?? session?.current_index ?? 0;
  const totalQuestions = session?.total_questions ?? 0;
  const questionIds = session?.question_ids ?? [];

  const loadQuestions = async () => {
    if (!session) return;
    if (!questionIds.length) return;
    const full = await fetchQuestionDetails(questionIds);
    // Keep session order
    const map = new Map(full.map((q) => [q.id, q]));
    setQuestions(questionIds.map((id) => map.get(id)).filter(Boolean) as Question[]);
    // A reload after a move can still carry an older index, which would jump back.
    if (movedInSession.current !== session.id) {
      setLocalCurrentIndex(session.current_index ?? 0);
    }
  };

  // Only when the list itself changes: a step or a new status must not load every
  // question again. TanStack Query keeps the array's identity while it is equal.
  useEffect(() => {
    loadQuestions();
  }, [session?.id, session?.question_ids]);

  // A failed batch leaves a gap in the list, so the next step tries again.
  const reloadMissingQuestions = () => {
    if (questions.length < questionIds.length) loadQuestions();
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

        if (progress) {
          // Construct attempts array from initial and last answer
          const attempts: string[] = [];
          if (progress.initial_answer) {
            attempts.push(progress.initial_answer);
          }
          // Add last answer if different from initial
          if (progress.last_answer && progress.last_answer !== progress.initial_answer) {
            attempts.push(progress.last_answer);
          }

          // Use last_answer if available, otherwise initial_answer
          const finalAnswer = progress.last_answer || progress.initial_answer;

          if (finalAnswer) {
            const answerState: AnswerState = {
              value: finalAnswer,
              isFirstAttempt: progress.attempts_count === 1,
              viewedSolution: progress.viewed_solution || false,
              attempts: attempts,
              originalAnswer: progress.initial_answer || undefined,
            };

            setQuestionProgress((prev) => new Map(prev).set(currentQuestion.id, answerState));
          }
        }
      } catch (error) {
        console.error('Error loading question progress:', error);
      }
    };

    loadProgress();
  }, [session?.id, user?.id, currentQuestion?.id]);

  const handleNext = async () => {
    if (!session) return;
    const nextIndex = currentIndex + 1;
    if (nextIndex >= (session.total_questions || 0)) {
      // Update status to completed and wait for it to finish
      try {
        await setStatus('completed');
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
    // Update UI immediately
    movedInSession.current = session.id;
    setLocalCurrentIndex(nextIndex);
    // Sync to database in background
    setIndex(nextIndex).catch((error) => {
      console.error('Error updating session index:', error);
    });
    reloadMissingQuestions();
  };

  const handlePrevious = async () => {
    if (!session) return;
    const prevIndex = Math.max(0, currentIndex - 1);
    // Update UI immediately
    movedInSession.current = session.id;
    setLocalCurrentIndex(prevIndex);
    // Sync to database in background
    setIndex(prevIndex).catch((error) => {
      console.error('Error updating session index:', error);
    });
    reloadMissingQuestions();
  };

  const handleQuit = async () => {
    try {
      await setStatus('paused');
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

  // This handler is just for notifying the component about state changes
  // The actual database write is handled by onSessionRecordAttempt below
  const handleAnswer = async () => {
    // Clear cached progress for this question so it's refetched next time
    if (currentQuestion) {
      setQuestionProgress((prev) => {
        const newMap = new Map(prev);
        newMap.delete(currentQuestion.id);
        return newMap;
      });
    }
  };

  // Nothing loads the edited question again, so going back to it needs the new version here.
  const handleQuestionUpdate = (updatedQuestion: Question) => {
    setQuestions((prev) => prev.map((q) => (q.id === updatedQuestion.id ? updatedQuestion : q)));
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
          onSessionRecordAttempt={async (answer, isCorrect, viewedSolution, isFirstAttempt) => {
            if (!session || !user || !currentQuestion) return;

            // Safety check: if isCorrect is not explicitly provided, calculate it
            // This prevents TypeError if correctAnswer is null/undefined
            const finalIsCorrect =
              isCorrect ??
              (currentQuestion.correctAnswer
                ? currentQuestion.correctAnswer.toUpperCase().startsWith(answer.toUpperCase())
                : false);

            await TrainingSessionService.recordAttempt({
              sessionId: session.id,
              userId: user.id,
              questionId: currentQuestion.id,
              answer,
              isCorrect: finalIsCorrect,
              viewedSolution,
              isFirstAttempt,
            });
          }}
        />
      </div>
    </div>
  );
};

export default TrainingSessionRunnerPage;
