import { useQuery } from "@tanstack/react-query";
import { RotateCw, Database, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useEffect, useState } from "react";

interface CrawlingProgressProps {
  sessionId: string;
}

interface CrawlStats {
  totalComments: number;
  pagesCrawled: number;
  uniqueSources: number;
  languages: string[];
  crawlProgress: {
    total: number;
    processed: number;
    failed: number;
    percentage: number;
  };
}

interface SourceProgress {
  website: string;
  comments: number;
  isActive: boolean;
}

export default function CrawlingProgress({ sessionId }: CrawlingProgressProps) {
  const [sourceProgress, setSourceProgress] = useState<SourceProgress[]>([
    { website: 'reddit', comments: 0, isActive: false },
    { website: 'twitter', comments: 0, isActive: false },
    { website: 'youtube', comments: 0, isActive: false },
    { website: 'stackoverflow', comments: 0, isActive: false },
  ]);
  const [startTime] = useState(new Date());
  const [duration, setDuration] = useState(0);

  const { data: stats, refetch } = useQuery<CrawlStats>({
    queryKey: ['/api/sessions', sessionId, 'stats'],
    refetchInterval: 5000,
  });

  const { lastMessage } = useWebSocket(`/ws?sessionId=${sessionId}`);

  useEffect(() => {
    const timer = setInterval(() => {
      setDuration(Math.floor((Date.now() - startTime.getTime()) / 1000));
    }, 1000);

    return () => clearInterval(timer);
  }, [startTime]);

  useEffect(() => {
    if (lastMessage) {
      const message = JSON.parse(lastMessage.data);
      
      if (message.type === 'progress') {
        refetch();
        
        // Update source progress
        if (message.data.website) {
          setSourceProgress(prev => 
            prev.map(source => ({
              ...source,
              isActive: source.website === message.data.website,
              comments: source.website === message.data.website 
                ? (message.data.totalComments || source.comments)
                : source.comments
            }))
          );
        }
      }
      
      if (message.type === 'comment') {
        refetch();
      }
      
      if (message.type === 'complete') {
        setSourceProgress(prev => 
          prev.map(source => ({ ...source, isActive: false }))
        );
      }
    }
  }, [lastMessage, refetch]);

  const formatDuration = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    
    if (hours > 0) {
      return `${hours}h ${minutes}m ${secs}s`;
    }
    return `${minutes}m ${secs}s`;
  };

  const getSourceIcon = (website: string) => {
    switch (website) {
      case 'reddit': return 'fab fa-reddit';
      case 'twitter': return 'fab fa-x-twitter';
      case 'youtube': return 'fab fa-youtube';
      case 'stackoverflow': return 'fab fa-stack-overflow';
      default: return 'fas fa-globe';
    }
  };

  const getSourceName = (website: string) => {
    switch (website) {
      case 'reddit': return 'Reddit';
      case 'twitter': return 'X (Twitter)';
      case 'youtube': return 'YouTube';
      case 'stackoverflow': return 'Stack Overflow';
      default: return website;
    }
  };

  const isActive = stats && stats.crawlProgress.percentage < 100;

  return (
    <Card data-testid="card-crawling-progress">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-x-2">
            {isActive ? (
              <RotateCw className="text-primary animate-spin w-4 h-4" />
            ) : (
              <Database className="text-muted-foreground w-4 h-4" />
            )}
            <CardTitle>
              {isActive ? 'Crawling Progress' : 'Crawling Complete'}
            </CardTitle>
          </div>
          <div className="flex items-center gap-x-2 text-sm text-muted-foreground">
            <Clock className="w-4 h-4" />
            <span data-testid="text-duration">{formatDuration(duration)}</span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-muted rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Total Comments</span>
              <span 
                className="text-2xl font-bold text-foreground" 
                data-testid="text-total-comments"
              >
                {stats?.totalComments?.toLocaleString() || '0'}
              </span>
            </div>
          </div>
          <div className="bg-muted rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Pages Crawled</span>
              <span 
                className="text-2xl font-bold text-foreground" 
                data-testid="text-pages-crawled"
              >
                {stats?.pagesCrawled || '0'}
              </span>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {sourceProgress.map((source) => (
            <div 
              key={source.website}
              className="flex items-center justify-between p-3 bg-muted/50 rounded-md"
              data-testid={`progress-${source.website}`}
            >
              <div className="flex items-center gap-x-3">
                <i className={`${getSourceIcon(source.website)} text-chart-1`}></i>
                <div>
                  <span className="text-sm font-medium text-foreground">
                    {getSourceName(source.website)}
                  </span>
                  <div className="text-xs text-muted-foreground">
                    {source.website === 'reddit' && 'r/iphone, r/apple, r/photography'}
                    {source.website === 'twitter' && '@mentions, #hashtags'}
                    {source.website === 'youtube' && 'Tech review channels'}
                    {source.website === 'stackoverflow' && 'Q&A discussions'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-x-2">
                <span className="text-sm text-muted-foreground">
                  {source.comments.toLocaleString()} comments
                </span>
                {source.isActive && (
                  <div className="w-2 h-2 bg-chart-2 rounded-full animate-pulse-dot"></div>
                )}
              </div>
            </div>
          ))}
        </div>

        {stats && (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">Overall Progress</span>
              <span className="text-sm text-muted-foreground" data-testid="text-progress-percentage">
                {stats.crawlProgress.percentage}%
              </span>
            </div>
            <Progress 
              value={stats.crawlProgress.percentage} 
              className="w-full"
              data-testid="progress-bar-overall"
            />
            {stats.crawlProgress.failed > 0 && (
              <div className="text-xs text-destructive mt-1">
                {stats.crawlProgress.failed} items failed
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
