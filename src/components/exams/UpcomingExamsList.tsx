import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/ds/States';
import { DaysUntilBadge, SessionStatusBadge } from '@/components/ds/StatusBadge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  ClipboardClock,
  Plus,
  Play,
  Settings,
  Trash2,
  Pencil,
  Lock,
  AlertCircle,
  Crown,
  BarChart3,
  List,
} from 'lucide-react';
import type { UpcomingExamWithStats } from '@/types/UpcomingExam';
import {
  getExamStatsForUser,
  splitExamNames,
  type ExamUserStats,
} from '@/services/UpcomingExamService';
import { useTrainingSessions } from '@/hooks/useTrainingSessions';
import { useRecallRooms } from '@/hooks/useRecallRoom';
import { RecallRoomLink } from '@/components/recall/RecallRoomLink';
import { roomsForExam } from '@/utils/recallRooms';
import { useNavigate } from 'react-router-dom';
import { useSubscription } from '@/contexts/SubscriptionContext';
import { useAICommentarySettings } from '@/hooks/useAICommentarySettings';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

function daysUntil(isoDate: string): number {
  const now = new Date();
  const target = new Date(isoDate);
  const diffMs = target.getTime() - now.getTime();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

interface UpcomingExamsListProps {
  exams: UpcomingExamWithStats[];
  onAddQuestions: (examId: string) => void;
  onStartTraining: (examId: string) => void;
  onDeleteExam?: (examId: string) => void;
  onEditExam?: (examId: string) => void;
  currentUserId?: string;
  onOpenAnalytics?: (examId: string) => void;
}

const UpcomingExamsList: React.FC<UpcomingExamsListProps> = ({
  exams,
  onAddQuestions,
  onStartTraining,
  onDeleteExam,
  onEditExam,
  currentUserId,
  onOpenAnalytics,
}) => {
  const [stats, setStats] = useState<Record<string, ExamUserStats>>({});
  const navigate = useNavigate();
  const { subscribed } = useSubscription();

  const { sessions } = useTrainingSessions(currentUserId);
  const { data: recallRooms = [] } = useRecallRooms(!!exams?.some((exam) => exam.exam_name));

  const {
    settings: { maxFreeSessions },
  } = useAICommentarySettings();

  // Check if user has reached the session limit
  const totalSessions = sessions?.length || 0;
  const hasReachedSessionLimit = !subscribed && totalSessions >= maxFreeSessions;

  // Load stats for all exams on mount
  useEffect(() => {
    if (!currentUserId || !exams || exams.length === 0) return;

    const loadAllStats = async () => {
      const statsPromises = exams.map(async (exam) => {
        try {
          const s = await getExamStatsForUser(exam.id, currentUserId);
          return { examId: exam.id, stats: s };
        } catch {
          return null;
        }
      });

      const results = await Promise.all(statsPromises);
      const newStats: Record<string, ExamUserStats> = {};
      results.forEach((result) => {
        if (result) {
          newStats[result.examId] = result.stats;
        }
      });
      setStats(newStats);
    };

    loadAllStats();
  }, [exams, currentUserId]);
  if (!exams || exams.length === 0) {
    return (
      <EmptyState
        icon={<ClipboardClock />}
        title="Noch keine bevorstehenden Prüfungen"
        description="Lege eine neue an, um zu starten."
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Session limit warning for free users */}
      {!subscribed && totalSessions >= 1 && (
        <Alert
          variant={totalSessions >= maxFreeSessions ? 'destructive' : 'default'}
          className="border-2"
        >
          <AlertCircle className="h-4 w-4" />
          <AlertTitle className="flex items-center gap-2">
            {totalSessions >= maxFreeSessions ? (
              <>Session-Limit erreicht</>
            ) : (
              <>
                Noch {maxFreeSessions - totalSessions} Session
                {maxFreeSessions - totalSessions !== 1 ? 's' : ''} verfügbar
              </>
            )}
          </AlertTitle>
          <AlertDescription className="mt-2">
            {totalSessions >= maxFreeSessions ? (
              <div className="space-y-2">
                <p>
                  Du hast das kostenlose Limit von {maxFreeSessions} Trainingsessions erreicht.
                  Lösche eine vorhandene Session oder upgrade zu Premium.
                </p>
                <div className="flex gap-2 mt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate('/training/sessions')}
                  >
                    Sessions verwalten
                  </Button>
                  <Button size="sm" variant="default" onClick={() => navigate('/subscription')}>
                    <Crown className="h-4 w-4 mr-2" />
                    Jetzt Upgraden
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p>
                  Du hast bereits {totalSessions} von {maxFreeSessions} kostenlosen
                  Trainings-Sessions erstellt. Mit Premium erhältst du unbegrenzte Sessions.
                </p>
                <Button size="sm" variant="outline" onClick={() => navigate('/subscription')}>
                  <Crown className="h-4 w-4 mr-2" />
                  Mehr erfahren
                </Button>
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {exams.map((exam) => {
          const days = daysUntil(exam.due_date);
          const st = stats[exam.id];
          const sessionsForExam = (sessions || []).filter((s) => {
            const fs = s.filter_settings as any;
            return fs && fs.source === 'exam' && fs.examId === exam.id;
          });
          return (
            <Card
              key={exam.id}
              className="group flex flex-col transition-colors hover:border-input"
            >
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div className="text-left min-w-0 flex-1 break-words">
                    <span className="font-medium">{exam.title}</span>
                  </div>
                  {/* Phones: date on its own line below title and gear; from sm: one row */}
                  <div className="order-last flex basis-full flex-wrap items-center gap-2 sm:order-none sm:basis-auto">
                    <div className="flex items-center text-sm text-muted-foreground gap-2">
                      <ClipboardClock className="h-4 w-4" />
                      <span>Prüfung am {new Date(exam.due_date).toLocaleDateString()}</span>
                    </div>
                    <DaysUntilBadge days={days} />
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Einstellungen"
                        aria-label={`Einstellungen für ${exam.title}`}
                      >
                        <Settings className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {onEditExam && (
                        <DropdownMenuItem onClick={() => onEditExam(exam.id)}>
                          <Pencil className="mr-2 h-4 w-4" />
                          Bearbeiten
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={() => onAddQuestions(exam.id)}>
                        <Plus className="mr-2 h-4 w-4" />
                        Fragen verwalten
                      </DropdownMenuItem>
                      {onDeleteExam && (
                        <DropdownMenuItem
                          onClick={() => onDeleteExam(exam.id)}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Prüfung löschen
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col gap-3">
                {roomsForExam(recallRooms, splitExamNames(exam.exam_name), exam.due_date).map(
                  (room) => (
                    <RecallRoomLink key={room.id} room={room} />
                  ),
                )}
                {exam.subject && (
                  <div className="text-sm">
                    Fach: <span className="font-medium">{exam.subject}</span>
                  </div>
                )}
                <div className="text-sm">
                  <span className="font-medium">{exam.linked_question_count}</span> Fragen
                </div>

                <div className="grid grid-cols-3 gap-3 text-sm">
                  <div className="rounded-md bg-muted p-2">
                    <div className="text-muted-foreground">Beantwortet</div>
                    <div className="text-lg font-semibold tabular-nums">
                      {st ? st.answered : '—'}
                    </div>
                  </div>
                  <div className="rounded-md bg-muted p-2">
                    <div className="text-muted-foreground">Richtig</div>
                    <div className="text-lg font-semibold tabular-nums">
                      {st ? st.correct : '—'}
                    </div>
                  </div>
                  <div className="rounded-md bg-muted p-2">
                    <div className="text-muted-foreground">Quote</div>
                    <div className="text-lg font-semibold tabular-nums">
                      {st ? `${st.percent_correct}%` : '—'}
                    </div>
                  </div>
                </div>

                <div className="mt-3 p-3 rounded-md border border-dashed text-sm">
                  <Link
                    to="/training/sessions"
                    className="mb-1 inline-block font-medium underline-offset-4 hover:text-primary hover:underline"
                    title="Alle Trainings-Sessions anzeigen"
                  >
                    Trainings-Sessions
                  </Link>
                  {sessionsForExam.length > 0 ? (
                    <div className="space-y-2">
                      {sessionsForExam.slice(0, 3).map((s) => (
                        <div key={s.id} className="flex items-center justify-between">
                          <div className="min-w-0">
                            <div className="font-medium truncate">{s.title}</div>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <span className="tabular-nums">
                                {s.current_index + 1}/{s.total_questions}
                              </span>
                              <SessionStatusBadge status={s.status} />
                            </div>
                          </div>
                          {s.status === 'completed' ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => navigate(`/training/session/${s.id}/analytics`)}
                            >
                              <BarChart3 className="h-3.5 w-3.5 mr-1" />
                              Auswertung
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => navigate(`/training/session/${s.id}`)}
                            >
                              <Play className="h-3.5 w-3.5 mr-1" />
                              Fortsetzen
                            </Button>
                          )}
                        </div>
                      ))}
                      {sessionsForExam.length > 3 && (
                        <button
                          onClick={() => navigate('/training/sessions')}
                          className="text-xs text-muted-foreground hover:text-primary hover:underline cursor-pointer transition-colors"
                        >
                          + {sessionsForExam.length - 3} weitere
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="text-muted-foreground">Keine Sessions zu dieser Prüfung</div>
                  )}
                </div>

                <div className="mt-auto flex flex-wrap gap-2">
                  {exam.linked_question_count === 0 ? (
                    <Button size="sm" onClick={() => onAddQuestions(exam.id)}>
                      <Plus className="h-4 w-4 mr-1" /> Fragen hinzufügen
                    </Button>
                  ) : (
                    <>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => onStartTraining(exam.id)}
                                disabled={hasReachedSessionLimit}
                              >
                                {hasReachedSessionLimit && <Lock className="h-4 w-4 mr-1" />}
                                {!hasReachedSessionLimit && <Play className="h-4 w-4 mr-1" />}
                                Neue Session erstellen
                              </Button>
                            </div>
                          </TooltipTrigger>
                          {hasReachedSessionLimit && (
                            <TooltipContent>
                              <p>Du hast das Limit von {maxFreeSessions} Sessions erreicht.</p>
                              <p className="font-semibold">
                                Upgrade auf Premium für unbegrenzte Sessions!
                              </p>
                            </TooltipContent>
                          )}
                        </Tooltip>
                      </TooltipProvider>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => navigate('/training/sessions')}
                      >
                        <List className="h-4 w-4 mr-1" />
                        Sessions
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => (onOpenAnalytics ? onOpenAnalytics(exam.id) : undefined)}
                        disabled={!onOpenAnalytics}
                      >
                        Auswertung
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
};

export default UpcomingExamsList;
