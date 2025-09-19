import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Loader2, Search, Users, ExternalLink, CheckCircle, Plus, X, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface DiscoveredSubreddit {
  id: string;
  sessionId: string;
  name: string;
  displayName: string;
  title: string;
  description: string;
  subscribers: number;
  relevanceScore: number;
}

interface SelectedSubreddit {
  id: string;
  sessionId: string;
  subredditName: string;
}

interface SubredditSelectorProps {
  sessionId: string;
  onSelectionComplete: (selectedCount: number) => void;
  onStartResearch?: () => void;
  isStartingResearch?: boolean;
}

export default function SubredditSelector({ sessionId, onSelectionComplete, onStartResearch, isStartingResearch }: SubredditSelectorProps) {
  const [selectedSubreddits, setSelectedSubreddits] = useState<string[]>([]);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [customSubreddit, setCustomSubreddit] = useState("");
  const [customSubreddits, setCustomSubreddits] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const { toast } = useToast();

  // Fetch discovered subreddits
  const { data: discoveredSubreddits = [], isLoading: isLoadingDiscovered, refetch: refetchDiscovered } = useQuery<DiscoveredSubreddit[]>({
    queryKey: ['discovered-subreddits', sessionId],
    queryFn: async () => {
      const response = await apiRequest('GET', `/api/sessions/${sessionId}/discovered-subreddits`);
      return response.json();
    },
    enabled: !!sessionId,
  });

  // Fetch already selected subreddits
  const { data: existingSelections = [] } = useQuery<SelectedSubreddit[]>({
    queryKey: ['selected-subreddits', sessionId],
    queryFn: async () => {
      const response = await apiRequest('GET', `/api/sessions/${sessionId}/selected-subreddits`);
      return response.json();
    },
    enabled: !!sessionId,
  });

  // Update selected subreddits when existing selections are loaded
  useEffect(() => {
    if (existingSelections.length > 0) {
      const selected = existingSelections.map(s => s.subredditName);
      setSelectedSubreddits(selected);
      onSelectionComplete(selected.length);
    }
  }, [existingSelections]); // Remove onSelectionComplete from dependencies to prevent unnecessary re-runs

  // Discover subreddits mutation
  const discoverMutation = useMutation({
    mutationFn: async () => {
      const queryParams = searchQuery.trim() ? `?query=${encodeURIComponent(searchQuery.trim())}` : '';
      const response = await apiRequest('GET', `/api/sessions/${sessionId}/discover-subreddits${queryParams}`);
      return response.json();
    },
    onSuccess: (data: DiscoveredSubreddit[]) => {
      toast({
        title: "Subreddits discovered",
        description: `Found ${data.length} relevant subreddits to choose from.`,
      });
      refetchDiscovered();
    },
    onError: () => {
      toast({
        title: "Discovery failed",
        description: "Failed to discover relevant subreddits. Please try again.",
        variant: "destructive",
      });
    },
  });

  // Save selections mutation
  const saveSelectionsMutation = useMutation({
    mutationFn: async (subredditNames: string[]) => {
      const response = await apiRequest('POST', `/api/sessions/${sessionId}/select-subreddits`, {
        subredditNames
      });
      return response.json();
    },
    onSuccess: (data: SelectedSubreddit[]) => {
      queryClient.invalidateQueries({ queryKey: ['selected-subreddits', sessionId] });
      onSelectionComplete(data.length);
      
      // If onStartResearch is provided, start research immediately after saving selections
      if (onStartResearch) {
        toast({
          title: "Starting research",
          description: `Selected ${data.length} subreddits, starting crawling process.`,
        });
        onStartResearch();
      } else {
        toast({
          title: "Selections saved",
          description: `Selected ${data.length} subreddits for crawling.`,
        });
      }
    },
    onError: () => {
      toast({
        title: "Save failed",
        description: "Failed to save subreddit selections.",
        variant: "destructive",
      });
    },
  });

  const handleDiscover = async () => {
    setIsDiscovering(true);
    try {
      await discoverMutation.mutateAsync();
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleSubredditToggle = (subredditName: string) => {
    setSelectedSubreddits(prev => {
      const newSelection = prev.includes(subredditName)
        ? prev.filter(name => name !== subredditName)
        : [...prev, subredditName];
      
      return newSelection;
    });
  };

  const handleAddCustomSubreddit = () => {
    const cleanName = customSubreddit.trim().toLowerCase().replace(/^r\//, '');
    
    if (!cleanName) {
      toast({
        title: "Invalid subreddit",
        description: "Please enter a valid subreddit name.",
        variant: "destructive",
      });
      return;
    }

    if (customSubreddits.includes(cleanName) || discoveredSubreddits.some(s => s.name === cleanName)) {
      toast({
        title: "Subreddit already added",
        description: "This subreddit is already in your list.",
        variant: "destructive",
      });
      return;
    }

    setCustomSubreddits(prev => [...prev, cleanName]);
    setSelectedSubreddits(prev => [...prev, cleanName]);
    setCustomSubreddit("");
    
    toast({
      title: "Subreddit added",
      description: `r/${cleanName} has been added to your selection.`,
    });
  };

  const handleRemoveCustomSubreddit = (subredditName: string) => {
    setCustomSubreddits(prev => prev.filter(name => name !== subredditName));
    setSelectedSubreddits(prev => prev.filter(name => name !== subredditName));
  };

  const handleSaveSelections = () => {
    // Use a callback to ensure we get the most current state
    setSelectedSubreddits(currentSelected => {
      if (currentSelected.length === 0) {
        toast({
          title: "No selections",
          description: "Please select at least one subreddit to proceed.",
          variant: "destructive",
        });
        return currentSelected; // Return unchanged state
      }

      // Update the parent immediately with the current count (fix race condition)
      onSelectionComplete(currentSelected.length);
      
      saveSelectionsMutation.mutate(currentSelected);
      return currentSelected; // Return unchanged state
    });
  };

  const formatSubscriberCount = (count: number): string => {
    if (count >= 1000000) {
      return `${(count / 1000000).toFixed(1)}M`;
    } else if (count >= 1000) {
      return `${(count / 1000).toFixed(1)}K`;
    }
    return count.toString();
  };

  if (isLoadingDiscovered && discoveredSubreddits.length === 0) {
    return (
      <Card data-testid="card-subreddit-selector">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Search className="w-4 h-4" />
            Reddit Subreddit Selection
          </CardTitle>
          <CardDescription>
            Discover and select relevant subreddits to crawl for your research.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin" />
            <span className="ml-2">Loading subreddits...</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="card-subreddit-selector">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="w-4 h-4" />
          Reddit Subreddit Selection
        </CardTitle>
        <CardDescription>
          Discover and select relevant subreddits to crawl for your research.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {discoveredSubreddits.length === 0 ? (
          <div className="text-center py-8 space-y-4">
            <Search className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
            <h3 className="text-lg font-medium mb-2">No subreddits discovered yet</h3>
            <p className="text-muted-foreground mb-4">
              Enter search terms to discover relevant subreddits for your research.
            </p>
            <div className="max-w-md mx-auto space-y-3">
              <Input
                placeholder="Enter search query (e.g., machine learning, javascript, gaming)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleDiscover();
                  }
                }}
                data-testid="input-search-query"
              />
              <Button 
                onClick={handleDiscover}
                disabled={isDiscovering || discoverMutation.isPending || !searchQuery.trim()}
                data-testid="button-discover-subreddits"
              >
                {isDiscovering || discoverMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Discovering...
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 mr-2" />
                    Discover Subreddits
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Badge variant="secondary" data-testid="badge-discovered-count">
                  {discoveredSubreddits.length} discovered
                </Badge>
                <Badge variant="outline" data-testid="badge-selected-count">
                  {selectedSubreddits.length} selected
                </Badge>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleDiscover}
                disabled={isDiscovering || discoverMutation.isPending}
                data-testid="button-rediscover"
              >
                {isDiscovering || discoverMutation.isPending ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Search className="w-3 h-3" />
                )}
              </Button>
            </div>

            <Separator />

            {/* Custom Subreddit Input */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium">Add Custom Subreddit</h3>
              <div className="flex gap-2">
                <div className="flex-1">
                  <Input
                    placeholder="Enter subreddit name (e.g., MachineLearning, programming)"
                    value={customSubreddit}
                    onChange={(e) => setCustomSubreddit(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomSubreddit();
                      }
                    }}
                    data-testid="input-custom-subreddit"
                  />
                </div>
                <Button
                  onClick={handleAddCustomSubreddit}
                  disabled={!customSubreddit.trim()}
                  size="sm"
                  data-testid="button-add-custom"
                >
                  <Plus className="w-4 h-4 mr-1" />
                  Add
                </Button>
              </div>
              
              {/* Display custom subreddits */}
              {customSubreddits.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-medium text-muted-foreground">Custom Subreddits:</h4>
                  <div className="flex flex-wrap gap-2">
                    {customSubreddits.map((subreddit) => (
                      <div
                        key={subreddit}
                        className="flex items-center gap-1 bg-primary/10 text-primary px-2 py-1 rounded-md text-sm"
                        data-testid={`custom-subreddit-${subreddit}`}
                      >
                        <span>r/{subreddit}</span>
                        <button
                          onClick={() => handleRemoveCustomSubreddit(subreddit)}
                          className="hover:bg-primary/20 rounded p-0.5"
                          data-testid={`remove-custom-${subreddit}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <Separator />

            {discoveredSubreddits.length > 0 && (
              <>
                <h3 className="text-sm font-medium">Discovered Subreddits</h3>
                <div className="space-y-3 max-h-96 overflow-y-auto">
              {discoveredSubreddits
                .sort((a, b) => b.relevanceScore - a.relevanceScore)
                .map((subreddit) => (
                <div
                  key={subreddit.id}
                  className="flex items-start space-x-3 p-3 border rounded-lg hover:bg-muted/50 transition-colors"
                  data-testid={`subreddit-item-${subreddit.name}`}
                >
                  <Checkbox
                    id={subreddit.id}
                    checked={selectedSubreddits.includes(subreddit.name)}
                    onCheckedChange={() => handleSubredditToggle(subreddit.name)}
                    data-testid={`checkbox-${subreddit.name}`}
                  />
                  <div className="flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <h4 className="font-medium text-sm">{subreddit.displayName}</h4>
                      {subreddit.subscribers > 0 && (
                        <Badge variant="outline" className="text-xs">
                          <Users className="w-3 h-3 mr-1" />
                          {formatSubscriberCount(subreddit.subscribers)}
                        </Badge>
                      )}
                      {subreddit.relevanceScore > 50 && (
                        <Badge variant="default" className="text-xs">
                          <CheckCircle className="w-3 h-3 mr-1" />
                          High Match
                        </Badge>
                      )}
                    </div>
                    {subreddit.title && (
                      <p className="text-sm font-medium text-foreground">
                        {subreddit.title}
                      </p>
                    )}
                    {subreddit.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2">
                        {subreddit.description}
                      </p>
                    )}
                    <a
                      href={`https://reddit.com/r/${subreddit.name}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center text-xs text-primary hover:underline"
                    >
                      <ExternalLink className="w-3 h-3 mr-1" />
                      View on Reddit
                    </a>
                  </div>
                </div>
                ))}
                </div>
              </>
            )}

            <Separator />

            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                {selectedSubreddits.length > 0 
                  ? `${selectedSubreddits.length} subreddit${selectedSubreddits.length === 1 ? '' : 's'} selected`
                  : "No subreddits selected"
                }
              </p>
              <Button
                onClick={handleSaveSelections}
                disabled={selectedSubreddits.length === 0 || saveSelectionsMutation.isPending || isStartingResearch}
                data-testid="button-confirm-and-start"
              >
                {saveSelectionsMutation.isPending || isStartingResearch ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    {onStartResearch ? "Starting Research..." : "Saving..."}
                  </>
                ) : (
                  onStartResearch ? (
                    <>
                      <Play className="w-4 h-4 mr-2" />
                      Confirm and Start Research
                    </>
                  ) : (
                    "Save Selections"
                  )
                )}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}