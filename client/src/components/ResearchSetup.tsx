import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Settings, Play, X, ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { insertResearchSessionSchema } from "@shared/schema";
import SubredditSelector from "./SubredditSelector";

const formSchema = insertResearchSessionSchema.extend({
  customWebsiteInput: z.string().optional(),
});

type FormData = z.infer<typeof formSchema>;

interface ResearchSetupProps {
  onSessionCreated: (sessionId: string) => void;
  onCancel: () => void;
}

const DEFAULT_WEBSITES = [
  { id: 'reddit', name: 'Reddit', icon: 'fab fa-reddit' },
  { id: 'twitter', name: 'X (Twitter)', icon: 'fab fa-x-twitter' },
  { id: 'youtube', name: 'YouTube', icon: 'fab fa-youtube' },
  { id: 'stackoverflow', name: 'Stack Overflow', icon: 'fab fa-stack-overflow' },
];

const TIMEFRAME_OPTIONS = [
  { value: 'last_7_days', label: 'Last 7 days' },
  { value: 'last_30_days', label: 'Last 30 days' },
  { value: 'last_3_months', label: 'Last 3 months' },
  { value: 'last_6_months', label: 'Last 6 months' },
  { value: 'last_year', label: 'Last year' },
];

export default function ResearchSetup({ onSessionCreated, onCancel }: ResearchSetupProps) {
  const [selectedWebsites, setSelectedWebsites] = useState<string[]>(['reddit', 'twitter']);
  const [customWebsites, setCustomWebsites] = useState<string[]>([]);
  const [stackoverflowTags, setStackoverflowTags] = useState<string[]>([]);
  const [currentStep, setCurrentStep] = useState<'setup' | 'subreddits' | 'starting'>('setup');
  const [tempSessionId, setTempSessionId] = useState<string>('');
  const [subredditSelectionCount, setSubredditSelectionCount] = useState(0);
  const { toast } = useToast();

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      product: "",
      timeframe: "last_30_days",
      websites: [],
      customWebsites: [],
    },
  });

  const createSessionMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const sessionData: any = {
        ...data,
        websites: selectedWebsites,
        customWebsites,
      };
      
      // Add StackOverflow tags to metadata if StackOverflow is selected
      if (selectedWebsites.includes('stackoverflow') && stackoverflowTags.length > 0) {
        sessionData.metadata = {
          stackoverflowTags: stackoverflowTags
        };
      }
      
      const response = await apiRequest('POST', '/api/sessions', sessionData);
      return response.json();
    },
    onSuccess: (session) => {
      setTempSessionId(session.id);
      
      // If Reddit is selected, go to subreddit selection step
      if (selectedWebsites.includes('reddit')) {
        setCurrentStep('subreddits');
        toast({
          title: "Research session created",
          description: "Please select relevant subreddits to crawl.",
        });
      } else {
        // Otherwise, proceed directly to start crawling
        toast({
          title: "Research session created", 
          description: "Crawling will begin automatically.",
        });
        onSessionCreated(session.id);
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to create research session",
        variant: "destructive",
      });
    },
  });

  const startCrawlingMutation = useMutation({
    mutationFn: async () => {
      // Call the backend to actually start the crawling process
      const response = await apiRequest('POST', `/api/sessions/${tempSessionId}/start-crawling`, {});
      return { id: tempSessionId, response: await response.json() };
    },
    onSuccess: (result) => {
      toast({
        title: "Starting research",
        description: "Crawling will begin automatically with selected subreddits.",
      });
      onSessionCreated(result.id);
    },
    onError: (error) => {
      console.error('Failed to start crawling:', error);
      toast({
        title: "Error", 
        description: "Failed to start research. Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleWebsiteToggle = (websiteId: string) => {
    setSelectedWebsites(prev => 
      prev.includes(websiteId) 
        ? prev.filter(id => id !== websiteId)
        : [...prev, websiteId]
    );
  };

  const addCustomWebsite = (website: string) => {
    if (website && !customWebsites.includes(website)) {
      setCustomWebsites(prev => [...prev, website]);
    }
  };

  const removeCustomWebsite = (website: string) => {
    setCustomWebsites(prev => prev.filter(w => w !== website));
  };

  const addStackOverflowTag = (tag: string) => {
    const cleanTag = tag.trim().toLowerCase();
    if (cleanTag && !stackoverflowTags.includes(cleanTag)) {
      setStackoverflowTags(prev => [...prev, cleanTag]);
    }
  };

  const removeStackOverflowTag = (tag: string) => {
    setStackoverflowTags(prev => prev.filter(t => t !== tag));
  };

  const onSubmit = (data: FormData) => {
    if (selectedWebsites.length === 0 && customWebsites.length === 0) {
      toast({
        title: "Error",
        description: "Please select at least one website to crawl",
        variant: "destructive",
      });
      return;
    }

    createSessionMutation.mutate(data);
  };

  const handleBackToSetup = () => {
    setCurrentStep('setup');
    setTempSessionId('');
    setSubredditSelectionCount(0);
  };

  const handleSubredditSelectionComplete = (count: number) => {
    setSubredditSelectionCount(count);
  };

  const handleStartCrawling = () => {
    if (subredditSelectionCount === 0) {
      toast({
        title: "No subreddits selected",
        description: "Please select at least one subreddit to proceed.",
        variant: "destructive",
      });
      return;
    }
    
    startCrawlingMutation.mutate();
  };

  // Render subreddit selection step
  if (currentStep === 'subreddits') {
    return (
      <div className="space-y-4">
        <Card data-testid="card-research-setup-subreddits">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-x-2">
                <Settings className="text-muted-foreground w-4 h-4" />
                <CardTitle>Select Subreddits</CardTitle>
              </div>
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={handleBackToSetup}
                data-testid="button-back-to-setup"
              >
                <ArrowLeft className="w-4 h-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-sm text-muted-foreground mb-4">
              Choose which Reddit communities to crawl for relevant discussions about your product.
            </div>
          </CardContent>
        </Card>
        
        <SubredditSelector 
          sessionId={tempSessionId}
          onSelectionComplete={handleSubredditSelectionComplete}
        />
        
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                onClick={handleBackToSetup}
                data-testid="button-back"
              >
                <ArrowLeft className="w-4 h-4 mr-2" />
                Back to Setup
              </Button>
              <Button
                onClick={handleStartCrawling}
                disabled={startCrawlingMutation.isPending || subredditSelectionCount === 0}
                data-testid="button-start-research-with-subreddits"
              >
                {startCrawlingMutation.isPending ? (
                  "Starting Research..."
                ) : (
                  <>
                    <Play className="w-4 h-4 mr-2" />
                    Start Research ({subredditSelectionCount} subreddits)
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <Card data-testid="card-research-setup">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-x-2">
            <Settings className="text-muted-foreground w-4 h-4" />
            <CardTitle>Research Setup</CardTitle>
          </div>
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={onCancel}
            data-testid="button-cancel-setup"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="product"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Product/Feature</FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g., iPhone 15 Pro camera, Apple iPhone 15, iPhone Pro" 
                      {...field}
                      data-testid="input-product"
                    />
                  </FormControl>
                  <div className="text-sm text-muted-foreground">
                    Enter product name and synonyms separated by commas. Each term will be used to find relevant discussions.
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="timeframe"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Time Frame</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger data-testid="select-timeframe">
                        <SelectValue placeholder="Select timeframe" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {TIMEFRAME_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="space-y-2">
              <Label>Target Websites</Label>
              <div className="space-y-2">
                {DEFAULT_WEBSITES.map((website) => (
                  <div key={website.id} className="flex items-center space-x-2">
                    <Checkbox
                      id={website.id}
                      checked={selectedWebsites.includes(website.id)}
                      onCheckedChange={() => handleWebsiteToggle(website.id)}
                      data-testid={`checkbox-${website.id}`}
                    />
                    <Label 
                      htmlFor={website.id}
                      className="text-sm font-normal cursor-pointer"
                    >
                      {website.name}
                    </Label>
                  </div>
                ))}
              </div>

              <div className="mt-4">
                <Label htmlFor="custom-website" className="text-sm">
                  Custom Websites
                </Label>
                <div className="flex gap-2 mt-2">
                  <Input
                    id="custom-website"
                    placeholder="https://example.com"
                    onKeyPress={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const target = e.target as HTMLInputElement;
                        addCustomWebsite(target.value);
                        target.value = '';
                      }
                    }}
                    data-testid="input-custom-website"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={(e) => {
                      const input = e.currentTarget.previousElementSibling as HTMLInputElement;
                      addCustomWebsite(input.value);
                      input.value = '';
                    }}
                    data-testid="button-add-website"
                  >
                    Add
                  </Button>
                </div>
                
                {customWebsites.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {customWebsites.map((website) => (
                      <div key={website} className="flex items-center justify-between bg-muted/50 px-2 py-1 rounded text-sm">
                        <span className="truncate">{website}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeCustomWebsite(website)}
                          data-testid={`button-remove-${website}`}
                        >
                          <X className="w-3 h-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* StackOverflow Tags Section */}
              {selectedWebsites.includes('stackoverflow') && (
                <div className="mt-4 p-4 border rounded-lg bg-muted/30">
                  <Label htmlFor="stackoverflow-tags" className="text-sm font-medium">
                    Stack Overflow Tags
                  </Label>
                  <p className="text-xs text-muted-foreground mt-1 mb-3">
                    Add specific tags to filter Stack Overflow questions (e.g., javascript, react, typescript)
                  </p>
                  <div className="flex gap-2 mt-2">
                    <Input
                      id="stackoverflow-tags"
                      placeholder="e.g., javascript, react, node.js"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const target = e.target as HTMLInputElement;
                          addStackOverflowTag(target.value);
                          target.value = '';
                        }
                      }}
                      data-testid="input-stackoverflow-tags"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={(e) => {
                        const input = e.currentTarget.previousElementSibling as HTMLInputElement;
                        addStackOverflowTag(input.value);
                        input.value = '';
                      }}
                      data-testid="button-add-stackoverflow-tag"
                    >
                      Add Tag
                    </Button>
                  </div>
                  
                  {stackoverflowTags.length > 0 && (
                    <div className="mt-3">
                      <div className="flex flex-wrap gap-2">
                        {stackoverflowTags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200 px-2 py-1 rounded-md text-xs"
                          >
                            {tag}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-4 w-4 p-0 hover:bg-blue-200 dark:hover:bg-blue-800"
                              onClick={() => removeStackOverflowTag(tag)}
                              data-testid={`button-remove-tag-${tag}`}
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </span>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        {stackoverflowTags.length} tag(s) selected
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={createSessionMutation.isPending}
              data-testid="button-start-research"
            >
              {createSessionMutation.isPending ? (
                "Starting Research..."
              ) : (
                <>
                  <Play className="w-4 h-4 mr-2" />
                  Start Research
                </>
              )}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
