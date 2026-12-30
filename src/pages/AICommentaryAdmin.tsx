import React from 'react';
import { useAdminRole } from '@/hooks/useAdminRole';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import SubjectReassignmentPanel from '@/components/admin/SubjectReassignmentPanel';
import CampaignManagement from '@/components/admin/CampaignManagement';
import QuestionEditorPanel from '@/components/admin/QuestionEditorPanel';
import { RecallRoomPanel } from '@/components/admin/RecallRoomPanel';
import { RefreshCw, AlertCircle, Megaphone, Edit, NotebookPen } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

const AICommentaryAdmin: React.FC = () => {
  const { isAdmin, loading } = useAdminRole();

  if (loading) {
    return (
      <div className="container mx-auto py-8 space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="container mx-auto py-8">
        <Card>
          <CardContent className="pt-6">
            <Alert>
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Access denied. You need administrator privileges to access this panel.
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto py-8 space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold md:text-3xl">Admin Panel</h1>
      </div>

      <Tabs defaultValue="subjects" className="w-full">
        <TabsList className="grid h-auto w-full grid-cols-2 md:grid-cols-4">
          <TabsTrigger value="subjects" className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4" />
            Fächer
          </TabsTrigger>
          <TabsTrigger value="campaigns" className="flex items-center gap-2">
            <Megaphone className="h-4 w-4" />
            Kampagnen
          </TabsTrigger>
          <TabsTrigger value="questions" className="flex items-center gap-2">
            <Edit className="h-4 w-4" />
            Fragen bearbeiten
          </TabsTrigger>
          <TabsTrigger value="recall" className="flex items-center gap-2">
            <NotebookPen className="h-4 w-4" />
            Protokolle
          </TabsTrigger>
        </TabsList>

        <TabsContent value="subjects" className="space-y-6">
          <SubjectReassignmentPanel />
        </TabsContent>

        <TabsContent value="campaigns" className="space-y-6">
          <CampaignManagement />
        </TabsContent>

        <TabsContent value="questions" className="space-y-6">
          <QuestionEditorPanel />
        </TabsContent>

        <TabsContent value="recall" className="space-y-6">
          <RecallRoomPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default AICommentaryAdmin;
