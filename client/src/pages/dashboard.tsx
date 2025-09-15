import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, History, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import ResearchSetup from "@/components/ResearchSetup";
import ActiveSessions from "@/components/ActiveSessions";
import CrawlingProgress from "@/components/CrawlingProgress";
import QuestionInterface from "@/components/QuestionInterface";
import DatabaseOverview from "@/components/DatabaseOverview";
import type { ResearchSession } from "@shared/schema";

export default function Dashboard() {
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const [showNewResearch, setShowNewResearch] = useState(false);

  const { data: sessions = [], refetch: refetchSessions } = useQuery<ResearchSession[]>({
    queryKey: ['/api/sessions'],
  });

  const activeSessions = sessions.filter(s => s.status === 'active');

  const handleSessionCreated = (sessionId: string) => {
    setSelectedSession(sessionId);
    setShowNewResearch(false);
    refetchSessions();
  };

  const handleSessionSelect = (sessionId: string) => {
    setSelectedSession(sessionId);
  };

  return (
    <div className="min-h-screen bg-background" data-testid="dashboard-container">
      {/* Header Navigation */}
      <header className="bg-card border-b border-border" data-testid="header-nav">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-x-3">
              <div className="h-8 w-8 bg-primary rounded-lg flex items-center justify-center">
                <Search className="text-primary-foreground w-4 h-4" />
              </div>
              <h1 className="text-lg font-semibold text-foreground" data-testid="app-title">
                Customer Insights Agent
              </h1>
            </div>
            <div className="flex items-center gap-x-4">
              <Button 
                variant="secondary"
                className="inline-flex items-center gap-x-2"
                data-testid="button-sessions-history"
              >
                <History className="w-4 h-4" />
                {sessions.length} Sessions
              </Button>
              <Button 
                onClick={() => setShowNewResearch(true)}
                className="inline-flex items-center gap-x-2"
                data-testid="button-new-research"
              >
                <Plus className="w-4 h-4" />
                New Research
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Research Setup & Sessions */}
          <div className="lg:col-span-1 space-y-6">
            {showNewResearch ? (
              <ResearchSetup 
                onSessionCreated={handleSessionCreated}
                onCancel={() => setShowNewResearch(false)}
              />
            ) : (
              <div className="bg-card rounded-lg border border-border p-6">
                <div className="text-center py-8">
                  <Search className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
                  <h3 className="text-lg font-medium text-card-foreground mb-2">
                    No Active Research
                  </h3>
                  <p className="text-sm text-muted-foreground mb-4">
                    Start a new research session to begin analyzing customer insights.
                  </p>
                  <Button 
                    onClick={() => setShowNewResearch(true)}
                    data-testid="button-start-research"
                  >
                    Start New Research
                  </Button>
                </div>
              </div>
            )}

            <ActiveSessions 
              sessions={sessions}
              selectedSession={selectedSession}
              onSessionSelect={handleSessionSelect}
            />
          </div>

          {/* Right Column: Main Content Area */}
          <div className="lg:col-span-2 space-y-6">
            {selectedSession ? (
              <>
                <CrawlingProgress sessionId={selectedSession} />
                <QuestionInterface sessionId={selectedSession} />
                <DatabaseOverview sessionId={selectedSession} />
              </>
            ) : (
              <div className="bg-card rounded-lg border border-border p-8">
                <div className="text-center">
                  <div className="mx-auto h-24 w-24 bg-muted rounded-full flex items-center justify-center mb-6">
                    <Search className="h-10 w-10 text-muted-foreground" />
                  </div>
                  <h2 className="text-xl font-semibold text-card-foreground mb-2">
                    Welcome to Customer Insights Agent
                  </h2>
                  <p className="text-muted-foreground mb-6 max-w-md mx-auto">
                    Create a new research session or select an existing one to start analyzing customer feedback and generating insights.
                  </p>
                  <div className="space-y-4">
                    <Button 
                      onClick={() => setShowNewResearch(true)}
                      size="lg"
                      data-testid="button-welcome-start"
                    >
                      Start Your First Research
                    </Button>
                    {sessions.length > 0 && (
                      <p className="text-sm text-muted-foreground">
                        Or select a session from the sidebar to continue
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
