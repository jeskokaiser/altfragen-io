import React, { useId } from 'react';
import { Trash2 } from 'lucide-react';
import QuestionImage from '@/components/questions/QuestionImage';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';

interface RemovableImageProps {
  /** What is removed, in a sentence and as the heading. */
  name: string;
  heading?: string;
  imageKey: string;
  isRemoved: boolean;
  onRemovedChange: (isRemoved: boolean) => void;
  /** Shown above the image while it stays. */
  children?: React.ReactNode;
}

/** An image of the question being edited. It goes when the question is saved. */
export const RemovableImage: React.FC<RemovableImageProps> = ({
  name,
  heading = name,
  imageKey,
  isRemoved,
  onRemovedChange,
  children,
}) => {
  const labelId = useId();

  if (isRemoved) {
    return (
      <div className="p-4 bg-danger-subtle border border-danger-border rounded-lg">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Trash2 className="h-4 w-4 text-danger" />
            <span className="text-sm font-medium text-danger">{name} wird entfernt</span>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => onRemovedChange(false)}>
            Rückgängig
          </Button>
        </div>
        <p className="text-xs text-danger mt-1">Das Bild wird beim Speichern der Frage entfernt.</p>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {children}
      <div role="group" aria-labelledby={labelId} className="space-y-2">
        <Label id={labelId}>{heading}</Label>
        <QuestionImage imageKey={imageKey} />
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="flex items-center gap-2 text-danger hover:text-danger-strong hover:bg-danger-subtle"
            >
              <Trash2 className="h-4 w-4" />
              Bild entfernen
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Bild entfernen</AlertDialogTitle>
              <AlertDialogDescription>
                Bist du sicher, dass du das Bild von dieser Frage entfernen möchtest? Diese Aktion
                kann nicht rückgängig gemacht werden.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Abbrechen</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => onRemovedChange(true)}
                className="bg-danger hover:bg-danger/90"
              >
                Bild entfernen
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
};
