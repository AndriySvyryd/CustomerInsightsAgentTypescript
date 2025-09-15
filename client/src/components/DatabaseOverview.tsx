import { useQuery, useMutation } from "@tanstack/react-query";
import { Database, RefreshCw, Trash2, AlertCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useEffect, useState } from "react";

interface DatabaseOverviewProps {
  sessionId: string;
}

interface DatabaseStats {
  totalComments: number;
  pagesCrawled: number;
  uniqueSources: number;
  languages: string[];
}

interface RecentAddition {
  id: string;
  content: string;
  username: string;
  website: string;
  timeAgo: string;
}

export default function DatabaseOverview({ sessionId }: DatabaseOverviewProps) {
  const [recentAdditions, setRecentAdditions] = useState<RecentAddition[]>([]);
  const { toast } = useToast();

  const { data: stats, isLoading } = useQuery<DatabaseStats>({
    queryKey: ['/api/sessions', sessionId, 'stats'],
    refetchInterval: 10000,
  });

  const { lastMessage } = useWebSocket(`/ws?sessionId=${sessionId}`);

  useEffect(() => {
    if (lastMessage) {
      const message = JSON.parse(lastMessage.data);
      
      if (message.type === 'comment') {
        const comment = message.data;
        const newAddition: RecentAddition = {
          id: comment.id,
          content: comment.content.slice(0, 80) + (comment.content.length > 80 ? '...' : ''),
          username: comment.username || 'anonymous',
          website: comment.website,
          timeAgo: 'Just now'
        };
        
        setRecentAdditions(prev => [newAddition, ...prev.slice(0, 4)]);
      }
    }
  }, [lastMessage]);

  const refreshMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest('POST', `/api/sessions/${sessionId}/refresh`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions', sessionId, 'stats']
      });
      toast({
        title: "Database refresh started",
        description: "New comments will be added automatically",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to refresh database",
        variant: "destructive",
      });
    },
  });

  const clearMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest('DELETE', `/api/sessions/${sessionId}/clear`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions']
      });
      toast({
        title: "Database cleared",
        description: "Research session has been deleted",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to clear database",
        variant: "destructive",
      });
    },
  });

  const getWebsiteColor = (website: string) => {
    switch (website) {
      case 'reddit': return 'bg-chart-1';
      case 'twitter': return 'bg-chart-2';
      case 'youtube': return 'bg-chart-3';
      case 'stackoverflow': return 'bg-chart-4';
      default: return 'bg-chart-5';
    }
  };

  const getWebsiteName = (website: string) => {
    switch (website) {
      case 'reddit': return 'Reddit';
      case 'twitter': return 'X';
      case 'youtube': return 'YouTube';
      case 'stackoverflow': return 'Stack Overflow';
      default: return 'Custom';
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  // Estimate database size (rough calculation)
  const estimatedSize = stats ? stats.totalComments * 500 : 0; // ~500 bytes per comment

  if (isLoading) {
    return (
      <Card data-testid="card-database-overview">
        <CardHeader>
          <CardTitle className="flex items-center gap-x-2">
            <Database className="w-4 h-4" />
            Vector Database Status
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
            {[...Array(4)].map((_, i) => (
              <Skeleton key={i} className="h-20" />
            ))}
          </div>
          <Skeleton className="h-32" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="card-database-overview">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-x-2">
            <Database className="text-muted-foreground w-4 h-4" />
            <CardTitle>Vector Database Status</CardTitle>
          </div>
          <div className="flex gap-x-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => refreshMutation.mutate()}
              disabled={refreshMutation.isPending}
              data-testid="button-refresh-database"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${refreshMutation.isPending ? 'animate-spin' : ''}`} />
              Update
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (window.confirm('Are you sure you want to clear this database? This action cannot be undone.')) {
                  clearMutation.mutate();
                }
              }}
              disabled={clearMutation.isPending}
              data-testid="button-clear-database"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              Clear
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="bg-muted rounded-lg p-4">
            <div className="text-center">
              <div 
                className="text-2xl font-bold text-foreground" 
                data-testid="stat-total-vectors"
              >
                {stats?.totalComments?.toLocaleString() || '0'}
              </div>
              <div className="text-xs text-muted-foreground">Total Vectors</div>
            </div>
          </div>
          <div className="bg-muted rounded-lg p-4">
            <div className="text-center">
              <div 
                className="text-2xl font-bold text-foreground" 
                data-testid="stat-unique-sources"
              >
                {stats?.uniqueSources || '0'}
              </div>
              <div className="text-xs text-muted-foreground">Unique Sources</div>
            </div>
          </div>
          <div className="bg-muted rounded-lg p-4">
            <div className="text-center">
              <div 
                className="text-2xl font-bold text-foreground" 
                data-testid="stat-languages"
              >
                {stats?.languages?.length || '0'}
              </div>
              <div className="text-xs text-muted-foreground">Languages</div>
            </div>
          </div>
          <div className="bg-muted rounded-lg p-4">
            <div className="text-center">
              <div 
                className="text-2xl font-bold text-foreground" 
                data-testid="stat-database-size"
              >
                {formatBytes(estimatedSize)}
              </div>
              <div className="text-xs text-muted-foreground">Database Size</div>
            </div>
          </div>
        </div>

        <div>
          <h3 className="text-sm font-medium text-card-foreground mb-3">Recent Additions</h3>
          <div className="space-y-2">
            {recentAdditions.length === 0 ? (
              <div className="text-center py-4 text-muted-foreground">
                <AlertCircle className="mx-auto w-6 h-6 mb-2 opacity-50" />
                <p className="text-sm">No recent additions</p>
              </div>
            ) : (
              recentAdditions.map((addition) => (
                <div 
                  key={addition.id}
                  className="flex items-center justify-between py-2 px-3 bg-muted/30 rounded-md text-xs"
                  data-testid={`recent-addition-${addition.id}`}
                >
                  <div className="flex items-center gap-x-2 flex-1 min-w-0">
                    <div className={`w-2 h-2 ${getWebsiteColor(addition.website)} rounded-full flex-shrink-0`}></div>
                    <span className="text-foreground truncate">
                      {getWebsiteName(addition.website)} comment from {addition.username}
                    </span>
                  </div>
                  <span className="text-muted-foreground flex-shrink-0 ml-2">
                    {addition.timeAgo}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {stats?.languages && stats.languages.length > 0 && (
          <div>
            <h3 className="text-sm font-medium text-card-foreground mb-2">Detected Languages</h3>
            <div className="flex flex-wrap gap-2">
              {stats.languages.map((lang) => (
                <span 
                  key={lang}
                  className="inline-flex items-center px-2 py-1 rounded-md bg-primary/10 text-primary text-xs"
                  data-testid={`language-${lang}`}
                >
                  {lang.toUpperCase()}
                </span>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
