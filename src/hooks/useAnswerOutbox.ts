import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { sendAnswers, startAnswerOutbox } from '@/services/answerOutbox';

const TOAST_ID = 'answers-stuck';

/**
 * Sends the user's training answers and the place in a session in the background,
 * and says when answers do not get through.
 */
export const useAnswerOutbox = (userId: string | undefined) => {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!userId) return;

    const stop = startAnswerOutbox(userId, (event) => {
      if (event.type === 'saved') {
        // An analysis opened before the answer was in counts it now.
        queryClient.invalidateQueries({ queryKey: ['session-progress', event.answer.sessionId] });
      } else if (event.type === 'state-saved') {
        const { sessionId, status } = event.state;
        queryClient.invalidateQueries({
          queryKey: ['training-session', sessionId, userId],
          // During the session nothing is read back, only the next visit checks: it
          // would be the whole question list on every step.
          refetchType: status ? 'active' : 'none',
        });
        // The lists show progress and status.
        queryClient.invalidateQueries({ queryKey: ['training-sessions', userId] });
      } else if (event.type === 'refused') {
        toast.error('Eine Antwort konnte nicht gespeichert werden');
      } else if (event.type === 'stuck') {
        toast.warning('Antworten sind noch nicht gespeichert', {
          id: TOAST_ID,
          description: 'Du kannst weiter kreuzen. Sie werden automatisch nachgesendet.',
          duration: Infinity,
          // Below, it would cover "Weiter" on a phone.
          position: 'top-center',
        });
      } else {
        toast.dismiss(TOAST_ID);
        toast.success('Alle Antworten sind gespeichert');
      }
    });

    // Timers stand still in a background tab, and the network may be back earlier.
    const sendNow = () => {
      if (document.visibilityState === 'visible') void sendAnswers();
    };
    window.addEventListener('online', sendNow);
    document.addEventListener('visibilitychange', sendNow);

    return () => {
      window.removeEventListener('online', sendNow);
      document.removeEventListener('visibilitychange', sendNow);
      toast.dismiss(TOAST_ID);
      stop();
    };
  }, [userId, queryClient]);
};
