import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { HelpCircle, Send, Bot, ExternalLink, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import TextWithLinks from "@/components/TextWithLinks";
import type { Question } from "@shared/schema";

interface QuestionInterfaceProps {
  sessionId: string;
}

export default function QuestionInterface({ sessionId }: QuestionInterfaceProps) {
  const [currentQuestion, setCurrentQuestion] = useState("");
  const { toast } = useToast();

  const { data: questions = [], isLoading } = useQuery<Question[]>({
    queryKey: ['/api/sessions', sessionId, 'questions'],
    refetchInterval: 10000,
  });

  const askQuestionMutation = useMutation({
    mutationFn: async (question: string) => {
      const response = await apiRequest('POST', `/api/sessions/${sessionId}/questions`, {
        question,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['/api/sessions', sessionId, 'questions']
      });
      setCurrentQuestion("");
      toast({
        title: "Question submitted",
        description: "AI is processing your question...",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to submit question",
        variant: "destructive",
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentQuestion.trim()) {
      askQuestionMutation.mutate(currentQuestion.trim());
    }
  };

  const formatTimeAgo = (date: string | Date) => {
    const now = new Date();
    const questionDate = new Date(date);
    const diffMs = now.getTime() - questionDate.getTime();
    const diffMins = Math.floor(diffMs / (1000 * 60));
    
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} min ago`;
    
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}d ago`;
  };

  const getWebsiteIcon = (website: string) => {
    switch (website) {
      case 'reddit': return 'fab fa-reddit';
      case 'twitter': return 'fab fa-x-twitter';
      case 'youtube': return 'fab fa-youtube';
      case 'stackoverflow': return 'fab fa-stack-overflow';
      default: return 'fas fa-globe';
    }
  };

  return (
    <Card data-testid="card-question-interface">
      <CardHeader>
        <div className="flex items-center gap-x-2">
          <HelpCircle className="text-muted-foreground w-4 h-4" />
          <CardTitle>Ask Questions</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={handleSubmit} className="flex gap-x-2">
          <Input
            value={currentQuestion}
            onChange={(e) => setCurrentQuestion(e.target.value)}
            placeholder="What are users saying about the camera quality?"
            className="flex-1"
            disabled={askQuestionMutation.isPending}
            data-testid="input-question"
          />
          <Button 
            type="submit" 
            disabled={askQuestionMutation.isPending || !currentQuestion.trim()}
            data-testid="button-ask-question"
          >
            {askQuestionMutation.isPending ? (
              <div className="animate-spin w-4 h-4 border-2 border-current border-t-transparent rounded-full" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </Button>
        </form>

        <div className="space-y-4">
          {isLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : questions.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <HelpCircle className="mx-auto w-8 h-8 mb-2 opacity-50" />
              <p>No questions asked yet.</p>
              <p className="text-sm">Ask your first question above to get insights from customer feedback.</p>
            </div>
          ) : (
            questions.map((question) => (
              <div 
                key={question.id} 
                className="border border-border rounded-lg p-4 bg-muted/30"
                data-testid={`question-${question.id}`}
              >
                <div className="flex items-start gap-x-3">
                  <div className="bg-primary/10 rounded-full p-2 flex-shrink-0">
                    <Bot className="text-primary w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="mb-2">
                      <h4 className="text-sm font-medium text-card-foreground mb-1">
                        {question.question}
                      </h4>
                      <div className="flex items-center gap-x-2 text-xs text-muted-foreground">
                        <Clock className="w-3 h-3" />
                        <span>{formatTimeAgo(question.createdAt)}</span>
                      </div>
                    </div>

                    {question.answer ? (
                      <div className="space-y-3">
                        <div data-testid={`answer-${question.id}`}>
                          <TextWithLinks 
                            text={question.answer}
                            className="text-sm text-card-foreground whitespace-pre-wrap"
                          />
                        </div>

                        {question.sources && Array.isArray(question.sources) && question.sources.length > 0 && (
                          <div className="border-t border-border pt-3">
                            <h5 className="text-xs font-medium text-muted-foreground mb-2">
                              Sources (Top {Math.min(question.sources.length, 5)}):
                            </h5>
                            <div className="space-y-2">
                              {(question.sources as any[]).slice(0, 5).map((source: any, index: number) => (
                                <div 
                                  key={index} 
                                  className="flex items-center justify-between text-xs"
                                  data-testid={`source-${question.id}-${index}`}
                                >
                                  <a 
                                    href={source.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline flex items-center gap-x-2 flex-1 min-w-0"
                                  >
                                    <i className={`${getWebsiteIcon(source.website)} w-3 h-3 flex-shrink-0`}></i>
                                    <span className="truncate">
                                      {source.username ? `${source.username} - ` : ''}
                                      {source.snippet || 'View source'}
                                    </span>
                                    <ExternalLink className="w-3 h-3 flex-shrink-0" />
                                  </a>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-x-2 text-sm text-muted-foreground">
                        <div className="animate-spin w-4 h-4 border-2 border-current border-t-transparent rounded-full" />
                        Processing question...
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {questions.length > 0 && (
          <Card>
            <CardContent className="pt-4">
              <h3 className="text-sm font-medium text-card-foreground mb-3">Recent Questions</h3>
              <div className="space-y-2">
                {questions.slice(1, 4).map((question) => (
                  <div 
                    key={question.id}
                    className="flex items-center justify-between py-2 hover:bg-muted/30 px-2 rounded cursor-pointer transition-colors"
                    onClick={() => setCurrentQuestion(question.question)}
                    data-testid={`recent-question-${question.id}`}
                  >
                    <span className="text-sm text-muted-foreground truncate flex-1 mr-2">
                      {question.question}
                    </span>
                    <span className="text-xs text-muted-foreground flex-shrink-0">
                      {formatTimeAgo(question.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </CardContent>
    </Card>
  );
}
