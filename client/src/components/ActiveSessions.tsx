import { Clock, Database, MoreVertical, Play, Pause, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ResearchSession } from "@shared/schema";

interface ActiveSessionsProps {
  sessions: ResearchSession[];
  selectedSession: string | null;
  onSessionSelect: (sessionId: string) => void;
}

export default function ActiveSessions({ 
  sessions, 
  selectedSession, 
  onSessionSelect 
}: ActiveSessionsProps) {
  const { toast } = useToast();

  const deleteSessionMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      const response = await apiRequest('DELETE', `/api/sessions/${sessionId}`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions']
      });
      toast({
        title: "Session deleted",
        description: "Research session has been removed",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete session",
        variant: "destructive",
      });
    },
  });

  const pauseSessionMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      const response = await apiRequest('PATCH', `/api/sessions/${sessionId}`, {
        status: 'paused'
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions']
      });
      toast({
        title: "Session paused",
        description: "Research session has been paused successfully",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to pause session",
        variant: "destructive",
      });
    },
  });

  const resumeSessionMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      const response = await apiRequest('PATCH', `/api/sessions/${sessionId}`, {
        status: 'active'
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions']
      });
      toast({
        title: "Session resumed",
        description: "Research session has been resumed successfully",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to resume session",
        variant: "destructive",
      });
    },
  });

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'active':
        return <Badge className="bg-chart-2 text-white" data-testid={`badge-active`}>Active</Badge>;
      case 'completed':
        return <Badge className="bg-chart-3 text-white" data-testid={`badge-completed`}>Complete</Badge>;
      case 'paused':
        return <Badge variant="secondary" data-testid={`badge-paused`}>Paused</Badge>;
      case 'error':
        return <Badge variant="destructive" data-testid={`badge-error`}>Error</Badge>;
      default:
        return <Badge variant="outline" data-testid={`badge-unknown`}>{status}</Badge>;
    }
  };

  const formatTimeAgo = (date: string | Date) => {
    const now = new Date();
    const sessionDate = new Date(date);
    const diffMs = now.getTime() - sessionDate.getTime();
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    
    if (diffHours < 1) return 'Less than an hour ago';
    if (diffHours < 24) return `${diffHours} hours ago`;
    
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays} days ago`;
  };

  const handleDeleteSession = (sessionId: string, event: React.MouseEvent) => {
    event.stopPropagation();
    if (window.confirm('Are you sure you want to delete this research session? This action cannot be undone.')) {
      deleteSessionMutation.mutate(sessionId);
    }
  };

  return (
    <Card data-testid="card-active-sessions">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-x-2">
            <Database className="text-muted-foreground w-4 h-4" />
            <CardTitle>Research Sessions</CardTitle>
          </div>
          <span className="text-xs text-muted-foreground" data-testid="text-session-count">
            {sessions.length} {sessions.length === 1 ? 'Session' : 'Sessions'}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        {sessions.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <Database className="mx-auto w-8 h-8 mb-2 opacity-50" />
            <p>No research sessions yet.</p>
            <p className="text-sm">Create your first session to get started.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {sessions.map((session) => (
              <div
                key={session.id}
                className={`border border-border rounded-md p-3 cursor-pointer transition-colors ${
                  selectedSession === session.id 
                    ? 'bg-accent border-primary' 
                    : 'hover:bg-accent/50'
                }`}
                onClick={() => onSessionSelect(session.id)}
                data-testid={`session-${session.id}`}
              >
                <div className="flex items-start justify-between mb-2">
                  <h3 className="text-sm font-medium text-card-foreground flex-1 mr-2">
                    {session.product}
                  </h3>
                  <div className="flex items-center gap-x-2">
                    {getStatusBadge(session.status)}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          className="h-6 w-6 p-0"
                          onClick={(e) => e.stopPropagation()}
                          data-testid={`button-session-menu-${session.id}`}
                        >
                          <MoreVertical className="h-3 w-3" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {session.status === 'active' && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              pauseSessionMutation.mutate(session.id);
                            }}
                            data-testid={`button-pause-${session.id}`}
                          >
                            <Pause className="mr-2 h-4 w-4" />
                            Pause
                          </DropdownMenuItem>
                        )}
                        {session.status === 'paused' && (
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              resumeSessionMutation.mutate(session.id);
                            }}
                            data-testid={`button-resume-${session.id}`}
                          >
                            <Play className="mr-2 h-4 w-4" />
                            Resume
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem 
                          className="text-destructive"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm('Are you sure you want to delete this session? This action cannot be undone.')) {
                              deleteSessionMutation.mutate(session.id);
                            }
                          }}
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
                <div className="flex items-center gap-x-4 text-xs text-muted-foreground">
                  <span data-testid={`text-comments-${session.id}`}>
                    {session.totalComments?.toLocaleString() || '0'} comments
                  </span>
                  <div className="flex items-center gap-x-1">
                    <Clock className="w-3 h-3" />
                    <span data-testid={`text-updated-${session.id}`}>
                      {formatTimeAgo(session.updatedAt)}
                    </span>
                  </div>
                </div>
                {session.websites && session.websites.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {session.websites.slice(0, 3).map((website) => (
                      <span 
                        key={website}
                        className="inline-block px-1.5 py-0.5 bg-muted rounded text-xs text-muted-foreground"
                        data-testid={`website-tag-${website}`}
                      >
                        {website}
                      </span>
                    ))}
                    {session.websites.length > 3 && (
                      <span className="inline-block px-1.5 py-0.5 bg-muted rounded text-xs text-muted-foreground">
                        +{session.websites.length - 3}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
