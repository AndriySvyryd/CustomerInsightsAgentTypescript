import { useQuery } from "@tanstack/react-query";
import { RotateCw, Database, Clock, TrendingUp, AlertCircle, CheckCircle, Activity, Users, Globe, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useEffect, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, PieChart, Pie, Cell, BarChart, Bar, ResponsiveContainer } from "recharts";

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
  currentUrl?: string;
}

interface WebsiteStats {
  website: string;
  count: number;
}

interface SelectedSubreddit {
  id: string;
  sessionId: string;
  subredditName: string;
  createdAt: string;
}

// Utility function to truncate URLs for display
const truncateUrl = (url: string, maxLength = 60): string => {
  if (!url || url.length <= maxLength) return url;
  
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname;
    const path = urlObj.pathname + urlObj.search;
    
    // Show domain + truncated path
    if (domain.length + path.length <= maxLength) {
      return domain + path;
    }
    
    // Show domain + ellipsis + end of path
    const availablePathLength = maxLength - domain.length - 3; // 3 for "..."
    if (availablePathLength > 10) {
      return domain + '...' + path.slice(-availablePathLength);
    }
    
    // Just show domain if path is too long
    return domain.length <= maxLength ? domain : domain.slice(0, maxLength - 3) + '...';
  } catch {
    // Fallback for invalid URLs
    return url.length <= maxLength ? url : url.slice(0, maxLength - 3) + '...';
  }
};

export default function CrawlingProgress({ sessionId }: CrawlingProgressProps) {
  const [sourceProgress, setSourceProgress] = useState<SourceProgress[]>([]);
  const [startTime, setStartTime] = useState<Date | null>(null);
  const [duration, setDuration] = useState(0);
  const [progressHistory, setProgressHistory] = useState<Array<{time: string, comments: number, pages: number, timestamp?: number}>>([]);
  const [crawlingRate, setCrawlingRate] = useState(0);
  const [successfulUrls, setSuccessfulUrls] = useState<string[]>([]);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);

  const { data: stats, refetch } = useQuery<CrawlStats>({
    queryKey: ['/api/sessions', sessionId, 'stats'],
    refetchInterval: 15000, // Reduced frequency since WebSocket handles real-time updates
  });

  const { data: websiteStats } = useQuery<WebsiteStats[]>({
    queryKey: ['/api/sessions', sessionId, 'website-stats'],
    refetchInterval: 30000, // Less frequent updates since this changes less often
  });

  const { data: selectedSubreddits } = useQuery<SelectedSubreddit[]>({
    queryKey: ['/api/sessions', sessionId, 'selected-subreddits'],
    refetchInterval: 60000, // Even less frequent since subreddits don't change during crawling
  });

  const { lastMessage } = useWebSocket(`/ws?sessionId=${sessionId}`);

  // Initialize sourceProgress with actual data from database
  useEffect(() => {
    if (websiteStats) {
      const allWebsites = ['reddit', 'twitter', 'youtube', 'stackoverflow', 'custom'];
      const initialProgress = allWebsites.map(website => {
        const stat = websiteStats.find(ws => ws.website === website);
        return {
          website,
          comments: stat?.count || 0,
          isActive: false,
          currentUrl: undefined,
        };
      });
      setSourceProgress(initialProgress);
    } else {
      // Fallback to default state if no data yet
      setSourceProgress([
        { website: 'reddit', comments: 0, isActive: false, currentUrl: undefined },
        { website: 'twitter', comments: 0, isActive: false, currentUrl: undefined },
        { website: 'youtube', comments: 0, isActive: false, currentUrl: undefined },
        { website: 'stackoverflow', comments: 0, isActive: false, currentUrl: undefined },
        { website: 'custom', comments: 0, isActive: false, currentUrl: undefined },
      ]);
    }
  }, [websiteStats]);

  // Get actual session start time from stats
  useEffect(() => {
    if (stats && !startTime) {
      // Use session creation time as the actual start time
      // For now, we'll estimate it based on the current time minus a reasonable duration
      // In a real implementation, you'd store this in the session data
      const estimatedStartTime = new Date(Date.now() - (duration * 1000));
      setStartTime(estimatedStartTime);
    }
  }, [stats, startTime, duration]);

  // Timer that stops when crawling is complete
  useEffect(() => {
    if (!startTime) return;
    
    const isActive = stats ? stats.crawlProgress.percentage < 100 : false;
    
    if (isActive) {
      const timer = setInterval(() => {
        setDuration(Math.floor((Date.now() - startTime.getTime()) / 1000));
      }, 1000);
      return () => clearInterval(timer);
    }
    // Timer stops when crawling is complete
  }, [startTime, stats]);

  // Set initial start time when component mounts
  useEffect(() => {
    if (!startTime) {
      setStartTime(new Date());
    }
  }, [startTime]);

  useEffect(() => {
    if (lastMessage) {
      const message = JSON.parse(lastMessage.data);
      
      if (message.type === 'progress') {
        // Track successful/failed URLs
        if (message.data.completedUrl) {
          setSuccessfulUrls(prev => [...prev.slice(-9), message.data.completedUrl]);
        }
        
        // Update source progress with current URL and active state
        if (message.data.website) {
          setSourceProgress(prev => 
            prev.map(source => ({
              ...source,
              isActive: source.website === message.data.website,
              currentUrl: source.website === message.data.website ? message.data.currentUrl : source.currentUrl
            }))
          );
        }
        
        // Update progress history for charts
        if (message.data.totalComments !== undefined) {
          const currentTime = new Date().toLocaleTimeString();
          const timestamp = Date.now();
          setProgressHistory(prev => {
            const newHistory = [
              ...prev.slice(-19), // Keep last 20 data points
              {
                time: currentTime,
                comments: message.data.totalComments,
                pages: message.data.pagesCrawled || 0,
                timestamp
              }
            ];
            
            // Calculate crawling rate (comments per minute) from history
            if (newHistory.length >= 2) {
              const current = newHistory[newHistory.length - 1];
              const previous = newHistory[newHistory.length - 2];
              if (current.timestamp && previous.timestamp) {
                const timeDiffMinutes = (current.timestamp - previous.timestamp) / 1000 / 60;
                const commentsDiff = current.comments - previous.comments;
                if (timeDiffMinutes > 0) {
                  setCrawlingRate(Math.round(commentsDiff / timeDiffMinutes));
                }
              }
            } else if (startTime) {
              // Fallback: total comments divided by elapsed time
              const timeDiff = (timestamp - startTime.getTime()) / 1000 / 60;
              setCrawlingRate(Math.round(message.data.totalComments / Math.max(timeDiff, 1)));
            }
            
            return newHistory;
          });
        }
      }
      
      if (message.type === 'comment') {
        // Update per-source comment count
        if (message.data.website) {
          setSourceProgress(prev => 
            prev.map(source => ({
              ...source,
              comments: source.website === message.data.website 
                ? source.comments + 1
                : source.comments
            }))
          );
        }
      }
      
      if (message.type === 'error') {
        if (message.data.url) {
          setFailedUrls(prev => [...prev.slice(-4), message.data.url]);
        }
      }
      
      if (message.type === 'complete') {
        setSourceProgress(prev => 
          prev.map(source => ({ ...source, isActive: false, currentUrl: undefined }))
        );
      }
    }
  }, [lastMessage, refetch, startTime]);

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

  const isActive = stats ? stats.crawlProgress.percentage < 100 : (lastMessage !== null);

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
          <div className="flex flex-col items-end gap-y-1 text-sm text-muted-foreground">
            <div className="flex items-center gap-x-2">
              <Clock className="w-4 h-4" />
              <span data-testid="text-duration">{formatDuration(duration)}</span>
            </div>
            {startTime && (
              <div className="text-xs">
                Started: {startTime.toLocaleTimeString()}
              </div>
            )}
            {!isActive && startTime && (
              <div className="text-xs text-chart-2">
                Completed: {new Date(startTime.getTime() + duration * 1000).toLocaleTimeString()}
              </div>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Real-time Metrics Grid */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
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
          <div className="bg-muted rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Rate (per min)</span>
              <div className="flex items-center gap-x-1">
                <TrendingUp className="w-4 h-4 text-chart-2" />
                <span className="text-2xl font-bold text-foreground" data-testid="text-crawling-rate">
                  {crawlingRate}
                </span>
              </div>
            </div>
          </div>
          <div className="bg-muted rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Success Rate</span>
              <div className="flex items-center gap-x-1">
                <CheckCircle className="w-4 h-4 text-chart-2" />
                <span className="text-2xl font-bold text-foreground">
                  {stats ? Math.round(((stats.crawlProgress.total - stats.crawlProgress.failed) / Math.max(stats.crawlProgress.total, 1)) * 100) : 0}%
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Progress Charts */}
        {progressHistory.length > 1 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-x-2">
                <Activity className="w-4 h-4" />
                Real-time Progress
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={progressHistory}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                  <XAxis dataKey="time" className="text-xs fill-muted-foreground" />
                  <YAxis className="text-xs fill-muted-foreground" />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: 'hsl(var(--card))', 
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '6px'
                    }}
                  />
                  <Line 
                    type="monotone" 
                    dataKey="comments" 
                    stroke="hsl(var(--chart-1))" 
                    strokeWidth={2}
                    name="Comments"
                  />
                  <Line 
                    type="monotone" 
                    dataKey="pages" 
                    stroke="hsl(var(--chart-2))" 
                    strokeWidth={2}
                    name="Pages"
                  />
                </LineChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        )}

        {/* Source Distribution */}
        {sourceProgress.some(s => s.comments > 0) && (
          <Card>
            <CardHeader>
              <CardTitle>Source Distribution</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <ResponsiveContainer width="100%" height={200}>
                  <PieChart>
                    <Pie
                      data={sourceProgress.filter(s => s.comments > 0)}
                      dataKey="comments"
                      nameKey="website"
                      cx="50%"
                      cy="50%"
                      outerRadius={70}
                    >
                      {sourceProgress.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={`hsl(var(--chart-${(index % 5) + 1}))`} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={sourceProgress.filter(s => s.comments > 0)}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                    <XAxis dataKey="website" className="text-xs fill-muted-foreground" />
                    <YAxis className="text-xs fill-muted-foreground" />
                    <Tooltip 
                      contentStyle={{ 
                        backgroundColor: 'hsl(var(--card))', 
                        border: '1px solid hsl(var(--border))',
                        borderRadius: '6px'
                      }}
                    />
                    <Bar dataKey="comments" fill="hsl(var(--chart-1))" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Selected Subreddits */}
        {selectedSubreddits && selectedSubreddits.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-x-2">
                <Users className="w-4 h-4 text-chart-1" />
                Selected Subreddits
                <span className="text-sm font-normal text-muted-foreground">({selectedSubreddits.length})</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {selectedSubreddits.map((subreddit) => {
                  const redditSource = sourceProgress.find(s => s.website === 'reddit');
                  const isRedditActive = redditSource?.isActive || false;
                  
                  return (
                    <div 
                      key={subreddit.id}
                      className="flex items-center justify-between p-3 bg-muted/30 rounded-lg border"
                      data-testid={`subreddit-${subreddit.subredditName}`}
                    >
                      <div className="flex items-center gap-x-2">
                        <div className="w-2 h-2 bg-chart-1 rounded-full"></div>
                        <span className="text-sm font-medium text-foreground">
                          r/{subreddit.subredditName}
                        </span>
                        {isRedditActive && (
                          <div className="w-1.5 h-1.5 bg-chart-2 rounded-full animate-pulse"></div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              
              {selectedSubreddits.length > 6 && (
                <div className="mt-3 text-xs text-muted-foreground text-center">
                  Showing all {selectedSubreddits.length} selected subreddits
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Live Crawling Status per Website */}
        {sourceProgress.some(s => s.isActive || s.currentUrl) && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-x-2">
                <Activity className="w-4 h-4 animate-pulse text-chart-2" />
                Live Crawling Activity
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {sourceProgress
                .filter(source => source.isActive || source.currentUrl)
                .map((source) => (
                  <div 
                    key={source.website}
                    className="flex items-center gap-x-3 p-3 bg-muted/30 rounded-lg border"
                    data-testid={`current-url-${source.website}`}
                  >
                    <div className="flex items-center gap-x-2 min-w-0 flex-1">
                      <div className="flex items-center gap-x-2">
                        <i className={`${getSourceIcon(source.website)} text-sm`} />
                        <span className="text-sm font-medium text-foreground">
                          {getSourceName(source.website)}
                        </span>
                        {source.isActive && (
                          <div className="w-2 h-2 bg-chart-2 rounded-full animate-pulse"></div>
                        )}
                      </div>
                      
                      {source.currentUrl && (
                        <div className="flex items-center gap-x-2 min-w-0 flex-1">
                          <ExternalLink className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                          <span 
                            className="text-xs font-mono text-muted-foreground truncate" 
                            title={source.currentUrl}
                          >
                            {truncateUrl(source.currentUrl, 50)}
                          </span>
                        </div>
                      )}
                    </div>
                    
                    <div className="text-xs text-muted-foreground">
                      {source.comments} comments
                    </div>
                  </div>
                ))}
              
              {(successfulUrls.length > 0 || failedUrls.length > 0) && (
                <div className="border-t pt-3 space-y-3">
                  {successfulUrls.length > 0 && (
                    <div>
                      <h4 className="text-sm font-medium mb-2 flex items-center gap-x-2">
                        <CheckCircle className="w-3 h-3 text-chart-2" />
                        Recently Completed
                      </h4>
                      <div className="space-y-1">
                        {successfulUrls.slice(-3).map((url, index) => (
                          <div key={index} className="text-xs text-muted-foreground font-mono truncate">
                            ✓ {truncateUrl(url, 60)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  
                  {failedUrls.length > 0 && (
                    <div>
                      <h4 className="text-sm font-medium mb-2 flex items-center gap-x-2">
                        <AlertCircle className="w-3 h-3 text-destructive" />
                        Recent Failures
                      </h4>
                      <div className="space-y-1">
                        {failedUrls.slice(-2).map((url, index) => (
                          <div key={index} className="text-xs text-destructive font-mono truncate">
                            ✗ {truncateUrl(url, 60)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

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
                    {source.website === 'reddit' && selectedSubreddits && selectedSubreddits.length > 0 
                      ? selectedSubreddits.slice(0, 3).map(sr => `r/${sr.subredditName}`).join(', ') + (selectedSubreddits.length > 3 ? ` +${selectedSubreddits.length - 3} more` : '')
                      : source.website === 'reddit' && 'No subreddits selected'}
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
