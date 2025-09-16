import { useParams, Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { format } from 'date-fns';

interface Comment {
  id: string;
  content: string;
  username: string;
  datePosted: string;
  website: string;
  sourceUrl: string;
  anchorUrl: string;
  metadata?: {
    extractionMethod?: string;
    videoTitle?: string;
    likes?: number;
    sourceType?: string;
  };
}

interface Session {
  id: string;
  productName: string;
  status: string;
  createdAt: string;
  enabledWebsites: string[];
}

export default function SessionDetail() {
  const { id } = useParams<{ id: string }>();

  const { data: session, isLoading: sessionLoading } = useQuery({
    queryKey: ['/api/sessions', id],
    enabled: !!id
  });

  const { data: comments = [], isLoading: commentsLoading } = useQuery({
    queryKey: ['/api/sessions', id, 'comments'],
    enabled: !!id
  });

  if (sessionLoading || commentsLoading) {
    return (
      <div className="container mx-auto py-8">
        <div className="animate-pulse">
          <div className="h-8 bg-muted rounded w-1/3 mb-6"></div>
          <div className="space-y-4">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="h-32 bg-muted rounded"></div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="container mx-auto py-8 text-center">
        <h1 className="text-2xl font-bold mb-4">Session Not Found</h1>
        <Link href="/">
          <Button>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Sessions
          </Button>
        </Link>
      </div>
    );
  }

  const sessionData = session as Session;
  const commentList = comments as Comment[];

  return (
    <div className="container mx-auto py-8">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" className="mb-4" data-testid="button-back">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Sessions
          </Button>
        </Link>
        
        <div className="flex items-center justify-between mb-4">
          <h1 className="text-3xl font-bold" data-testid="text-session-title">
            {sessionData.productName} Research
          </h1>
          <Badge variant={sessionData.status === 'completed' ? 'default' : 'secondary'} data-testid="badge-status">
            {sessionData.status}
          </Badge>
        </div>
        
        <p className="text-muted-foreground mb-2">
          Created: {format(new Date(sessionData.createdAt), 'PPP at p')}
        </p>
        
        <div className="flex gap-2 mb-6">
          {sessionData.enabledWebsites?.map(website => (
            <Badge key={website} variant="outline" data-testid={`badge-website-${website}`}>
              {website}
            </Badge>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-semibold">Comments ({commentList.length})</h2>
        </div>
        
        {commentList.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted-foreground">
              No comments extracted yet. The research may still be in progress.
            </CardContent>
          </Card>
        ) : (
          commentList.map((comment) => (
            <Card key={comment.id} data-testid={`card-comment-${comment.id}`}>
              <CardHeader>
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <CardTitle className="flex items-center gap-2" data-testid={`text-username-${comment.id}`}>
                      {comment.username}
                      <Badge variant="secondary" data-testid={`badge-website-${comment.id}`}>
                        {comment.website}
                      </Badge>
                      {comment.metadata?.sourceType && (
                        <Badge variant="outline" data-testid={`badge-source-${comment.id}`}>
                          {comment.metadata.sourceType}
                        </Badge>
                      )}
                    </CardTitle>
                    <CardDescription className="flex items-center gap-4 mt-1">
                      <span data-testid={`text-date-${comment.id}`}>
                        {format(new Date(comment.datePosted), 'PPp')}
                      </span>
                      {comment.metadata?.likes && (
                        <span data-testid={`text-likes-${comment.id}`}>
                          {comment.metadata.likes} likes
                        </span>
                      )}
                    </CardDescription>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    asChild
                    data-testid={`button-source-${comment.id}`}
                  >
                    <a href={comment.sourceUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  </Button>
                </div>
                {comment.metadata?.videoTitle && (
                  <p className="text-sm text-muted-foreground" data-testid={`text-video-${comment.id}`}>
                    From: {comment.metadata.videoTitle}
                  </p>
                )}
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-wrap" data-testid={`text-content-${comment.id}`}>
                  {comment.content}
                </p>
                {comment.metadata?.extractionMethod && (
                  <p className="text-xs text-muted-foreground mt-2" data-testid={`text-method-${comment.id}`}>
                    Extracted via: {comment.metadata.extractionMethod}
                  </p>
                )}
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}