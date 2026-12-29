import React from 'react';
import { toast } from 'sonner';
import DifficultyBadge from './DifficultyBadge';
import DifficultyToggle from './DifficultyToggle';
import { useAuth } from '@/contexts/AuthContext';
import { useQuestionRating } from '@/hooks/useQuestionRating';

interface DifficultyControlsProps {
  questionId: string;
  difficulty: number;
  disabled?: boolean;
  semester?: string;
  year?: string;
  subject?: string;
}

const DifficultyControls: React.FC<DifficultyControlsProps> = ({
  questionId,
  difficulty,
  disabled = false,
  semester,
  year,
  subject,
}) => {
  const { user } = useAuth();
  const { rating, rate } = useQuestionRating(questionId, disabled ? undefined : user?.id);
  // The user's own difficulty overrides the question's default.
  const currentDifficulty = rating?.userDifficulty ?? difficulty;
  const attemptsCount = rating?.attemptsCount ?? 0;

  const handleDifficultyChange = async (value: string) => {
    if (disabled) return;

    const newDifficulty = parseInt(value);
    if (isNaN(newDifficulty) || newDifficulty < 1 || newDifficulty > 5) return;

    if (!user) {
      toast.error('Du musst angemeldet sein, um die Schwierigkeit zu ändern');
      return;
    }

    try {
      await rate(newDifficulty);
      toast.info('Persönlicher Schwierigkeitsgrad aktualisiert');
    } catch (error) {
      console.error('Error updating difficulty:', error);
      toast.error('Fehler beim Aktualisieren des Schwierigkeitsgrads');
    }
  };

  return (
    <div className="flex flex-col gap-4 mb-4">
      <div className="flex justify-between items-center">
        <DifficultyBadge
          attemptsCount={attemptsCount}
          semester={semester}
          year={year}
          subject={subject}
        />
      </div>

      <DifficultyToggle
        value={currentDifficulty.toString()}
        onValueChange={handleDifficultyChange}
        disabled={disabled}
      />
    </div>
  );
};

export default DifficultyControls;
