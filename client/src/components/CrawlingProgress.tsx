import { useQuery, useMutation } from "@tanstack/react-query";
import { RotateCw, Database, Clock, TrendingUp, AlertCircle, CheckCircle, Activity, Users, Globe, ExternalLink, RefreshCw, MessageSquare, Video, HelpCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useEffect, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, PieChart, Pie, Cell, BarChart, Bar, ResponsiveContainer } from "recharts";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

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
  embeddingProgress: {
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
  retryStatus?: RetryStatus;
}

interface RetryStatus {
  state: 'idle' | 'cooldown' | 'blocked';
  timeRemainingMs: number;
  nextRetryAt?: Date;
  lastErrorType?: string;
}

interface RateLimitStatus {
  website: string;
  isLimited: boolean;
  quotaUsage?: {
    requestsThisMinute: number;
    requestsThisHour: number;
    requestsThisDay: number;
    quotaLimits: {
      requestsPerMinute?: number;
      requestsPerHour?: number;
      requestsPerDay?: number;
    };
  };
  cooldownInfo?: {
    state: string;
    timeRemainingMs: number;
    nextRetryAt?: Date;
    lastErrorType?: string;
  };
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

// Utility function to convert timeframe to human-readable text
const formatTimeframe = (timeframe: string): string => {
  const timeframeMap: Record<string, string> = {
    'last_7_days': 'Last 7 days',
    'last_30_days': 'Last 30 days',
    'last_3_months': 'Last 3 months',
    'last_6_months': 'Last 6 months',
    'last_year': 'Last year'
  };
  
  return timeframeMap[timeframe] || timeframe;
};

export default function CrawlingProgress({ sessionId }: CrawlingProgressProps) {
  const [sourceProgress, setSourceProgress] = useState<SourceProgress[]>([]);
  const [startTime, setStartTime] = useState<Date | null>(null);
  const [duration, setDuration] = useState(0);
  const [progressHistory, setProgressHistory] = useState<Array<{time: string, comments: number, pages: number, timestamp?: number}>>([]);
  const [crawlingRate, setCrawlingRate] = useState(0);
  const [successfulUrls, setSuccessfulUrls] = useState<string[]>([]);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [retryStatuses, setRetryStatuses] = useState<Map<string, RetryStatus>>(new Map());
  const [rateLimitStatuses, setRateLimitStatuses] = useState<Map<string, RateLimitStatus>>(new Map());
  const [previousRateLimitStatuses, setPreviousRateLimitStatuses] = useState<Map<string, RateLimitStatus>>(new Map());
  const [lastToastTimes, setLastToastTimes] = useState<Map<string, number>>(new Map());
  const [lastRateLimitUpdate, setLastRateLimitUpdate] = useState<Date | null>(null);
  const { toast } = useToast();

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

  // Fetch session data to get selected websites and timeframe
  const { data: session } = useQuery<{
    id: string;
    websites: string[];
    product: string;
    status: string;
    timeframe: string;
    customWebsites?: string[];
    metadata?: {
      customDomains?: string[];
    };
  }>({
    queryKey: ['/api/sessions', sessionId],
    refetchInterval: 60000, // Session data doesn't change during crawling
  });

  const { data: retryStatusData } = useQuery<Array<{
    website: string;
    state: string;
    timeRemainingMs: number;
    nextRetryAt?: Date;
    lastErrorType?: string;
  }>>({
    queryKey: ['/api/sessions', sessionId, 'retry-status'],
    refetchInterval: 5000, // Frequent updates for countdown timers
  });

  const { lastMessage } = useWebSocket(`/ws?sessionId=${sessionId}`);

  const resetCooldownsMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest('POST', `/api/sessions/${sessionId}/reset-cooldowns`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions', sessionId, 'retry-status']
      });
      toast({
        title: "Cooldowns reset",
        description: "All retry timers have been cleared",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to reset cooldowns",
        variant: "destructive",
      });
    },
  });

  // Update retry statuses when data changes
  useEffect(() => {
    if (retryStatusData) {
      const newRetryStatuses = new Map<string, RetryStatus>();
      retryStatusData.forEach(status => {
        newRetryStatuses.set(status.website, {
          state: status.state as 'idle' | 'cooldown' | 'blocked',
          timeRemainingMs: status.timeRemainingMs,
          nextRetryAt: status.nextRetryAt ? new Date(status.nextRetryAt) : undefined,
          lastErrorType: status.lastErrorType
        });
      });
      setRetryStatuses(newRetryStatuses);
      
      // Immediately update sourceProgress with new retry statuses
      setSourceProgress(prev => 
        prev.map(source => ({
          ...source,
          retryStatus: newRetryStatuses.get(source.website)
        }))
      );
    }
  }, [retryStatusData]);

  // Initialize sourceProgress with actual data from database, filtered by selected websites
  useEffect(() => {
    // Only show progress for websites that were actually selected in this session
    let selectedWebsites = session?.websites || [];
    
    // Include each custom website URL as a separate entry instead of grouping under 'custom'
    if (session?.customWebsites && session.customWebsites.length > 0) {
      selectedWebsites = [...selectedWebsites, ...session.customWebsites];
    }
    
    if (selectedWebsites.length > 0) {
      if (websiteStats) {
        const initialProgress = selectedWebsites.map(website => {
          // Now that backend returns individual stats for custom websites by their URL,
          // we can find stats directly by matching the website/URL
          const stat = websiteStats.find(ws => ws.website === website);
          const retryStatus = retryStatuses.get(website);
          return {
            website,
            comments: stat?.count || 0,
            isActive: false,
            currentUrl: undefined,
            retryStatus,
          };
        });
        setSourceProgress(initialProgress);
      } else {
        // Fallback to default state if no data yet - include retry status
        const defaultProgress = selectedWebsites.map(website => {
          const retryStatus = retryStatuses.get(website);
          return {
            website,
            comments: 0,
            isActive: false,
            currentUrl: undefined,
            retryStatus,
          };
        });
        setSourceProgress(defaultProgress);
      }
    } else {
      // If no session data yet, keep sourceProgress empty
      setSourceProgress([]);
    }
  }, [websiteStats, retryStatuses, session?.websites, session?.customWebsites, session?.metadata?.customDomains]);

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
      
      if (message.type === 'retry_status') {
        // Update retry statuses from WebSocket
        if (message.data.cooldowns) {
          const newRetryStatuses = new Map<string, RetryStatus>();
          message.data.cooldowns.forEach((cooldown: any) => {
            newRetryStatuses.set(cooldown.website, {
              state: cooldown.state,
              timeRemainingMs: cooldown.timeRemainingMs,
              nextRetryAt: cooldown.nextRetryAt ? new Date(cooldown.nextRetryAt) : undefined,
              lastErrorType: cooldown.lastErrorType
            });
          });
          setRetryStatuses(newRetryStatuses);
          
          // Update source progress with new retry statuses
          setSourceProgress(prev => 
            prev.map(source => ({
              ...source,
              retryStatus: newRetryStatuses.get(source.website)
            }))
          );
        }
      }
      
      if (message.type === 'rate_limit_status') {
        // Handle enhanced rate limiting status updates
        if (message.data.rateLimitStatuses) {
          const newRateLimitStatuses = new Map<string, RateLimitStatus>();
          message.data.rateLimitStatuses.forEach((status: RateLimitStatus) => {
            newRateLimitStatuses.set(status.website, status);
          });
          
          // Store previous statuses before updating
          setPreviousRateLimitStatuses(new Map(rateLimitStatuses));
          setRateLimitStatuses(newRateLimitStatuses);
          setLastRateLimitUpdate(new Date(message.data.timestamp));
          
          // Show toast notifications only on state transitions (not limited -> limited)
          const now = Date.now();
          const TOAST_DEBOUNCE_MS = 3 * 60 * 1000; // 3 minutes debounce per website
          
          message.data.rateLimitStatuses.forEach((status: RateLimitStatus) => {
            const previousStatus = rateLimitStatuses.get(status.website);
            const lastToastTime = lastToastTimes.get(status.website) || 0;
            
            // Only toast on state transitions: not limited -> limited
            const wasNotLimited = !previousStatus || !previousStatus.isLimited;
            const isNowLimited = status.isLimited && (status.cooldownInfo?.timeRemainingMs || 0) > 0;
            const hasStateChanged = wasNotLimited && isNowLimited;
            const canShowToast = now - lastToastTime > TOAST_DEBOUNCE_MS;
            
            if (hasStateChanged && canShowToast) {
              const timeRemaining = Math.round((status.cooldownInfo?.timeRemainingMs || 0) / 1000);
              toast({
                title: `${getSourceName(status.website)} Rate Limited`,
                description: `Waiting ${timeRemaining}s before retry due to API limits`,
                variant: "default",
              });
              
              // Update last toast time for this website
              setLastToastTimes(prev => new Map(prev).set(status.website, now));
            }
          });
        }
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

  const formatCountdown = (milliseconds: number) => {
    if (milliseconds <= 0) return '0s';
    
    const totalSeconds = Math.ceil(milliseconds / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    
    if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
  };

  const getSourceIcon = (website: string) => {
    switch (website) {
      case 'reddit': return MessageSquare;
      case 'twitter': return MessageSquare;
      case 'youtube': return Video;
      case 'stackoverflow': return HelpCircle;
      default:
        // If it's a custom website URL or unknown, use Globe icon
        return Globe;
    }
  };

  const getSourceName = (website: string) => {
    switch (website) {
      case 'reddit': return 'Reddit';
      case 'twitter': return 'X (Twitter)';
      case 'youtube': return 'YouTube';
      case 'stackoverflow': return 'Stack Overflow';
      default:
        // For custom websites, return the URL itself
        return website;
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
            {session?.timeframe && (
              <div className="text-xs font-medium text-foreground" data-testid="text-timeframe">
                Timeframe: {formatTimeframe(session.timeframe)}
              </div>
            )}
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
                        <div className="flex items-center">
                          {/* Use helper function that already handles custom websites correctly */}
                          {(() => {
                            const IconComponent = getSourceIcon(source.website);
                            return <IconComponent className="w-4 h-4 text-chart-1" />;
                          })()}
                        </div>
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
                    
                    <div className="flex items-center gap-x-2">
                      <div className="text-xs text-muted-foreground">
                        {source.comments} comments
                      </div>
                      {source.retryStatus && source.retryStatus.state !== 'idle' && (
                        <div className="flex items-center gap-x-1 px-2 py-1 bg-orange-100 dark:bg-orange-900/20 rounded">
                          <Clock className="w-3 h-3 text-orange-500" />
                          <span className="text-xs text-orange-600 font-mono">
                            {formatCountdown(source.retryStatus.timeRemainingMs)}
                          </span>
                        </div>
                      )}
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

        {/* Rate Limiting Status Section */}
        {rateLimitStatuses.size > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-x-2">
                <Clock className="w-4 h-4 text-amber-500" />
                Rate Limiting Status
                {lastRateLimitUpdate && (
                  <span className="text-xs text-muted-foreground font-normal">
                    Updated {lastRateLimitUpdate.toLocaleTimeString()}
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {Array.from(rateLimitStatuses.values()).map((rateLimitStatus) => (
                <div 
                  key={rateLimitStatus.website}
                  className={`p-3 rounded-lg border ${
                    rateLimitStatus.isLimited 
                      ? 'bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800' 
                      : 'bg-green-50 dark:bg-green-950/20 border-green-200 dark:border-green-800'
                  }`}
                  data-testid={`rate-limit-${rateLimitStatus.website}`}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-x-3">
                      {rateLimitStatus.website === 'custom' ? (
                        <Globe className="w-4 h-4 text-chart-1" />
                      ) : (
                        <i className={`${getSourceIcon(rateLimitStatus.website)} text-sm`}></i>
                      )}
                      <div>
                        <div className="flex items-center gap-x-2">
                          <span className="text-sm font-medium">
                            {getSourceName(rateLimitStatus.website)}
                          </span>
                          {rateLimitStatus.isLimited ? (
                            <span className="px-2 py-1 text-xs bg-amber-100 dark:bg-amber-900 text-amber-800 dark:text-amber-200 rounded-full">
                              Rate Limited
                            </span>
                          ) : (
                            <span className="px-2 py-1 text-xs bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200 rounded-full">
                              Active
                            </span>
                          )}
                        </div>
                        
                        {/* Quota Usage Information */}
                        {rateLimitStatus.quotaUsage && (
                          <div className="mt-2 space-y-1">
                            <div className="text-xs text-muted-foreground">Quota Usage:</div>
                            <div className="grid grid-cols-3 gap-2 text-xs">
                              {rateLimitStatus.quotaUsage.quotaLimits.requestsPerMinute && (
                                <div className="flex flex-col">
                                  <span className="text-muted-foreground">Per Minute</span>
                                  <span className={`font-mono ${
                                    rateLimitStatus.quotaUsage.requestsThisMinute >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerMinute
                                      ? 'text-red-600 dark:text-red-400'
                                      : rateLimitStatus.quotaUsage.requestsThisMinute >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerMinute * 0.8
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-green-600 dark:text-green-400'
                                  }`}>
                                    {rateLimitStatus.quotaUsage.requestsThisMinute}/{rateLimitStatus.quotaUsage.quotaLimits.requestsPerMinute}
                                  </span>
                                </div>
                              )}
                              {rateLimitStatus.quotaUsage.quotaLimits.requestsPerHour && (
                                <div className="flex flex-col">
                                  <span className="text-muted-foreground">Per Hour</span>
                                  <span className={`font-mono ${
                                    rateLimitStatus.quotaUsage.requestsThisHour >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerHour
                                      ? 'text-red-600 dark:text-red-400'
                                      : rateLimitStatus.quotaUsage.requestsThisHour >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerHour * 0.8
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-green-600 dark:text-green-400'
                                  }`}>
                                    {rateLimitStatus.quotaUsage.requestsThisHour}/{rateLimitStatus.quotaUsage.quotaLimits.requestsPerHour}
                                  </span>
                                </div>
                              )}
                              {rateLimitStatus.quotaUsage.quotaLimits.requestsPerDay && (
                                <div className="flex flex-col">
                                  <span className="text-muted-foreground">Per Day</span>
                                  <span className={`font-mono ${
                                    rateLimitStatus.quotaUsage.requestsThisDay >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerDay
                                      ? 'text-red-600 dark:text-red-400'
                                      : rateLimitStatus.quotaUsage.requestsThisDay >= rateLimitStatus.quotaUsage.quotaLimits.requestsPerDay * 0.8
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-green-600 dark:text-green-400'
                                  }`}>
                                    {rateLimitStatus.quotaUsage.requestsThisDay}/{rateLimitStatus.quotaUsage.quotaLimits.requestsPerDay}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                    
                    {/* Countdown Timer for Rate Limits */}
                    {rateLimitStatus.cooldownInfo && rateLimitStatus.cooldownInfo.timeRemainingMs > 0 && (
                      <div className="flex flex-col items-end">
                        <div className="flex items-center gap-x-2 text-amber-600 dark:text-amber-400">
                          <AlertCircle className="w-4 h-4" />
                          <span className="text-sm font-medium">Waiting</span>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-mono font-bold text-amber-700 dark:text-amber-300">
                            {formatCountdown(rateLimitStatus.cooldownInfo.timeRemainingMs)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            until retry
                          </div>
                          {rateLimitStatus.cooldownInfo.lastErrorType && (
                            <div className="text-xs text-muted-foreground mt-1">
                              Reason: {rateLimitStatus.cooldownInfo.lastErrorType}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold">Source Progress</h3>
            {Array.from(retryStatuses.values()).some(status => status.state !== 'idle') && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => resetCooldownsMutation.mutate()}
                disabled={resetCooldownsMutation.isPending}
                className="flex items-center gap-x-1"
                data-testid="button-reset-cooldowns"
              >
                <RefreshCw className={`w-3 h-3 ${resetCooldownsMutation.isPending ? 'animate-spin' : ''}`} />
                Reset Cooldowns
              </Button>
            )}
          </div>
          {sourceProgress.map((source) => (
            <div 
              key={source.website}
              className="flex items-center justify-between p-3 bg-muted/50 rounded-md"
              data-testid={`progress-${source.website}`}
            >
              <div className="flex items-center gap-x-3">
                {(() => {
                  const IconComponent = getSourceIcon(source.website);
                  return <IconComponent className="w-4 h-4 text-chart-1" />;
                })()}
                <div>
                  <span className="text-sm font-medium text-foreground">
                    {getSourceName(source.website)}
                  </span>
                  <div className="text-xs text-muted-foreground">
                    <span data-testid={`source-description-${source.website}`}>
                      {source.website === 'reddit' && selectedSubreddits && selectedSubreddits.length > 0 
                        ? selectedSubreddits.slice(0, 3).map(sr => `r/${sr.subredditName}`).join(', ') + (selectedSubreddits.length > 3 ? ` +${selectedSubreddits.length - 3} more` : '')
                        : source.website === 'reddit' && 'No subreddits selected'}
                      {source.website === 'twitter' && '@mentions, #hashtags'}
                      {source.website === 'youtube' && 'Tech review channels'}
                      {source.website === 'stackoverflow' && 'Q&A discussions'}
                      {session?.customWebsites?.includes(source.website) && 'Custom website content'}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-x-2">
                <span className="text-sm text-muted-foreground">
                  {source.comments.toLocaleString()} comments
                </span>
                {source.retryStatus && source.retryStatus.state !== 'idle' && (
                  <div className="flex items-center gap-x-1">
                    <Clock className="w-3 h-3 text-orange-500" />
                    <span className="text-xs text-orange-600 font-mono">
                      {formatCountdown(source.retryStatus.timeRemainingMs)}
                    </span>
                  </div>
                )}
                {source.isActive && (
                  <div className="w-2 h-2 bg-chart-2 rounded-full animate-pulse-dot"></div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Embedding Progress Section */}
        {stats && stats.embeddingProgress && (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-muted-foreground">Embedding Generation</span>
              <span className="text-sm text-muted-foreground" data-testid="text-embedding-percentage">
                {stats.embeddingProgress.percentage}%
              </span>
            </div>
            <Progress 
              value={stats.embeddingProgress.percentage} 
              className="w-full"
              data-testid="progress-bar-embedding"
            />
            <div className="text-xs text-muted-foreground mt-1">
              {stats.embeddingProgress.processed.toLocaleString()} of {stats.embeddingProgress.total.toLocaleString()} comments processed
            </div>
          </div>
        )}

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
