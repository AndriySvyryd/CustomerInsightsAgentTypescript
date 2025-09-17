import { InsertComment } from '@shared/schema';
import { retryManager } from './retry-manager';

interface StackExchangeQuestion {
  question_id: number;
  title: string;
  body?: string;
  score: number;
  answer_count: number;
  view_count: number;
  creation_date: number;
  owner: {
    display_name?: string;
    user_id?: number;
  };
  tags: string[];
  is_answered: boolean;
  link: string;
}

interface StackExchangeAnswer {
  answer_id: number;
  question_id: number;
  body: string;
  score: number;
  is_accepted: boolean;
  creation_date: number;
  owner: {
    display_name?: string;
    user_id?: number;
  };
}

interface StackExchangeComment {
  comment_id: number;
  post_id: number;
  body: string;
  score: number;
  creation_date: number;
  owner: {
    display_name?: string;
    user_id?: number;
  };
  post_type: string;
}

interface RateLimitConfig {
  maxRetries: number;
  baseDelay: number;
  maxDelay: number;
  jitterRange: number;
}

class CircuitBreaker {
  private failureCount = 0;
  private lastFailureTime = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';

  constructor(private config: {
    failureThreshold: number;
    recoveryTimeout: number;
    monitoringPeriod: number;
  }) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (Date.now() - this.lastFailureTime > this.config.recoveryTimeout) {
        this.state = 'half-open';
      } else {
        throw new Error('Circuit breaker is open');
      }
    }

    try {
      const result = await operation();
      if (this.state === 'half-open') {
        this.reset();
      }
      return result;
    } catch (error) {
      this.recordFailure();
      throw error;
    }
  }

  private recordFailure(): void {
    this.failureCount++;
    this.lastFailureTime = Date.now();
    if (this.failureCount >= this.config.failureThreshold) {
      this.state = 'open';
    }
  }

  private reset(): void {
    this.failureCount = 0;
    this.state = 'closed';
  }

  public resetCircuitBreaker(): void {
    console.log('[CircuitBreaker] Manually resetting circuit breaker state');
    this.reset();
  }
}

export class StackOverflowExtractor {
  private rateLimitConfig: RateLimitConfig = {
    maxRetries: 3,
    baseDelay: 2000,
    maxDelay: 30000,
    jitterRange: 0.1
  };

  private circuitBreaker = new CircuitBreaker({
    failureThreshold: 5,
    recoveryTimeout: 60000, // 1 minute
    monitoringPeriod: 300000 // 5 minutes
  });

  private readonly baseUrl = 'https://api.stackexchange.com/2.3';
  private readonly apiKey = process.env.STACKEXCHANGE_API_KEY;

  constructor() {
    if (!this.apiKey) {
      console.warn('StackExchange API key not found, using reduced quotas');
    }
  }

  async extractContent(tags: string[], sessionId: string, maxItems = 20): Promise<InsertComment[]> {
    console.log(`[StackOverflow Extractor] Starting extraction for tags: ${tags.join(', ')}`);
    
    return this.circuitBreaker.execute(async () => {
      const comments: InsertComment[] = [];

      try {
        // Reduce maxItems to limit API calls and respect rate limits
        const adjustedMaxItems = Math.min(maxItems, 10);
        
        // Fetch questions for the given tags
        const questions = await this.fetchQuestions(tags, adjustedMaxItems);
        console.log(`[StackOverflow Extractor] Found ${questions.length} questions`);

        // Process each question, but limit the number to further reduce API calls
        const questionsToProcess = questions.slice(0, 5); // Process max 5 questions to limit API calls
        
        for (const question of questionsToProcess) {
          // Add question as a comment
          comments.push(this.convertQuestionToComment(question, sessionId));

          // Fetch and add answers for this question with rate limiting delay
          await this.sleep(2000); // Increase delay to 2 seconds between API calls
          const answers = await this.fetchAnswers(question.question_id);
          
          // Limit to top 3 answers per question to reduce API calls
          const topAnswers = answers.slice(0, 3);
          for (const answer of topAnswers) {
            comments.push(this.convertAnswerToComment(answer, question, sessionId));
          }

          // Skip individual comment fetching to drastically reduce API calls
          // The main question and answer content is usually more valuable than individual comments
          console.log(`[StackOverflow Extractor] Processed question ${question.question_id} with ${topAnswers.length} answers`);
          
          // Add longer delay between questions to respect rate limits
          await this.sleep(3000);
        }

        console.log(`[StackOverflow Extractor] Successfully extracted ${comments.length} items from ${questionsToProcess.length} questions`);
        return comments;

      } catch (error) {
        console.error('[StackOverflow Extractor] Extraction failed:', error instanceof Error ? error.message : String(error));
        throw error;
      }
    });
  }

  private async fetchQuestions(tags: string[], maxItems: number): Promise<StackExchangeQuestion[]> {
    const tagString = tags.join(';');
    const params = new URLSearchParams({
      site: 'stackoverflow',
      tagged: tagString,
      sort: 'votes',
      order: 'desc',
      pagesize: Math.min(maxItems, 100).toString(),
      filter: 'withbody'
    });

    if (this.apiKey) {
      params.set('key', this.apiKey);
    }

    const response = await this.makeApiRequest(`${this.baseUrl}/questions?${params}`);
    return response.items || [];
  }

  private async fetchAnswers(questionId: number): Promise<StackExchangeAnswer[]> {
    const params = new URLSearchParams({
      site: 'stackoverflow',
      sort: 'votes',
      order: 'desc',
      filter: 'withbody'
    });

    if (this.apiKey) {
      params.set('key', this.apiKey);
    }

    const response = await this.makeApiRequest(`${this.baseUrl}/questions/${questionId}/answers?${params}`);
    return response.items || [];
  }

  private async fetchComments(postId: number, postType: 'question' | 'answer'): Promise<StackExchangeComment[]> {
    const endpoint = postType === 'question' ? 'questions' : 'answers';
    const params = new URLSearchParams({
      site: 'stackoverflow',
      sort: 'creation',
      order: 'asc'
    });

    if (this.apiKey) {
      params.set('key', this.apiKey);
    }

    const response = await this.makeApiRequest(`${this.baseUrl}/${endpoint}/${postId}/comments?${params}`);
    return (response.items || []).map((comment: any) => ({
      ...comment,
      post_type: postType
    }));
  }

  private async makeApiRequest(url: string): Promise<any> {
    // Check quota before making request
    const canMakeRequest = await retryManager.trackRequest('stackoverflow');
    if (!canMakeRequest) {
      const quotaDelay = retryManager.calculateQuotaDelay('stackoverflow');
      console.warn(`[StackOverflow Extractor] Quota exceeded, delaying request by ${quotaDelay}ms`);
      throw new Error(`StackOverflow API quota exceeded. Please wait ${Math.round(quotaDelay / 1000)} seconds before retrying.`);
    }

    let lastError: Error;
    
    for (let attempt = 0; attempt <= this.rateLimitConfig.maxRetries; attempt++) {
      try {
        console.log(`[StackOverflow Extractor] Making API request to: ${new URL(url).pathname}${new URL(url).search.replace(/key=[^&]*/, 'key=***')}`);
        const response = await fetch(url);
        
        if (!response.ok) {
          if (response.status === 400) {
            throw new Error(`Bad request: ${response.statusText}`);
          } else if (response.status === 429) {
            const backoffTime = this.calculateBackoff(attempt);
            console.log(`[StackOverflow Extractor] Rate limited, backing off for ${backoffTime}ms`);
            await this.sleep(backoffTime);
            continue;
          } else if (response.status >= 500) {
            throw new Error(`Server error: ${response.status} ${response.statusText}`);
          } else {
            throw new Error(`HTTP error: ${response.status} ${response.statusText}`);
          }
        }

        const data = await response.json();
        
        // Check for API error responses
        if (data.error_message) {
          throw new Error(`StackExchange API error: ${data.error_message}`);
        }

        // Log quota information
        if (data.quota_remaining !== undefined) {
          console.log(`[StackOverflow Extractor] API quota remaining: ${data.quota_remaining}`);
        }

        return data;

      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        if (attempt < this.rateLimitConfig.maxRetries) {
          const backoffTime = this.calculateBackoff(attempt);
          console.warn(`[StackOverflow Extractor] Request failed (attempt ${attempt + 1}), retrying in ${backoffTime}ms:`, lastError.message);
          await this.sleep(backoffTime);
        }
      }
    }

    throw lastError!;
  }

  private calculateBackoff(attempt: number): number {
    const delay = Math.min(
      this.rateLimitConfig.baseDelay * Math.pow(2, attempt),
      this.rateLimitConfig.maxDelay
    );
    
    const jitter = delay * this.rateLimitConfig.jitterRange * (Math.random() - 0.5);
    return Math.max(1000, delay + jitter);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  public resetCircuitBreaker(): void {
    console.log('[StackOverflow Extractor] Resetting circuit breaker');
    this.circuitBreaker.resetCircuitBreaker();
  }

  private detectLanguageHeuristic(content: string): string {
    // Simple heuristic-based language detection
    const text = content.toLowerCase();
    
    // English indicators (most StackOverflow content is English)
    if (/\b(the|and|is|are|was|were|have|has|will|would|could|should|this|that|function|method|class|variable)\b/.test(text)) {
      return 'en';
    }
    
    // Spanish indicators
    if (/\b(el|la|es|son|y|de|en|un|una|que|con|función|método|clase|variable)\b/.test(text)) {
      return 'es';
    }
    
    // German indicators
    if (/\b(der|die|das|ist|sind|und|von|in|ein|eine|dass|mit|funktion|methode|klasse|variable)\b/.test(text)) {
      return 'de';
    }
    
    // French indicators
    if (/\b(le|la|les|est|sont|et|de|dans|un|une|que|avec|fonction|méthode|classe|variable)\b/.test(text)) {
      return 'fr';
    }
    
    // Default to English for StackOverflow content
    return 'en';
  }

  private stripHtml(html: string | null | undefined): string {
    if (!html || typeof html !== 'string') {
      return '';
    }
    
    return html
      .replace(/<[^>]*>/g, '') // Remove HTML tags
      .replace(/&nbsp;/g, ' ') // Replace &nbsp; with space
      .replace(/&lt;/g, '<')   // Replace &lt; with <
      .replace(/&gt;/g, '>')   // Replace &gt; with >
      .replace(/&amp;/g, '&')  // Replace &amp; with &
      .replace(/&quot;/g, '"') // Replace &quot; with "
      .replace(/&#39;/g, "'")  // Replace &#39; with '
      .trim();
  }

  private convertQuestionToComment(question: StackExchangeQuestion, sessionId: string): InsertComment {
    const title = this.stripHtml(question.title || '');
    const body = question.body ? this.stripHtml(question.body) : '';
    const content = body ? `${title}\n\n${body}` : title;
    
    return {
      sessionId,
      sourceUrl: question.link || '',
      anchorUrl: question.link || '',
      username: question.owner?.display_name || 'anonymous',
      content: content.slice(0, 2000), // Limit content length
      datePosted: new Date((question.creation_date || 0) * 1000),
      languageCode: this.detectLanguageHeuristic(content),
      website: 'stackoverflow',
      metadata: {
        type: 'question',
        questionId: question.question_id,
        score: question.score || 0,
        answerCount: question.answer_count || 0,
        viewCount: question.view_count || 0,
        tags: question.tags || [],
        isAnswered: question.is_answered || false,
        extractedAt: new Date().toISOString(),
        extractionMethod: 'stackexchange-api'
      }
    };
  }

  private convertAnswerToComment(answer: StackExchangeAnswer, question: StackExchangeQuestion, sessionId: string): InsertComment {
    const content = this.stripHtml(answer.body || '');
    
    return {
      sessionId,
      sourceUrl: question.link || '',
      anchorUrl: `${question.link || ''}#${answer.answer_id || ''}`,
      username: answer.owner?.display_name || 'anonymous',
      content: content.slice(0, 2000), // Limit content length
      datePosted: new Date((answer.creation_date || 0) * 1000),
      languageCode: this.detectLanguageHeuristic(content),
      website: 'stackoverflow',
      metadata: {
        type: 'answer',
        questionId: question.question_id,
        answerId: answer.answer_id,
        score: answer.score || 0,
        isAccepted: answer.is_accepted || false,
        questionTitle: this.stripHtml(question.title || ''),
        extractedAt: new Date().toISOString(),
        extractionMethod: 'stackexchange-api'
      }
    };
  }

  private convertCommentToComment(
    comment: StackExchangeComment, 
    question: StackExchangeQuestion, 
    sessionId: string,
    answerId?: number
  ): InsertComment {
    const content = this.stripHtml(comment.body || '');
    const anchorUrl = answerId 
      ? `${question.link || ''}#comment${comment.comment_id || ''}_${answerId}`
      : `${question.link || ''}#comment${comment.comment_id || ''}_${question.question_id || ''}`;
    
    return {
      sessionId,
      sourceUrl: question.link || '',
      anchorUrl,
      username: comment.owner?.display_name || 'anonymous',
      content,
      datePosted: new Date((comment.creation_date || 0) * 1000),
      languageCode: this.detectLanguageHeuristic(content),
      website: 'stackoverflow',
      metadata: {
        type: 'comment',
        questionId: question.question_id,
        commentId: comment.comment_id,
        postId: comment.post_id,
        postType: comment.post_type,
        score: comment.score || 0,
        questionTitle: this.stripHtml(question.title || ''),
        ...(answerId && { answerId }),
        extractedAt: new Date().toISOString(),
        extractionMethod: 'stackexchange-api'
      }
    };
  }
}

export default StackOverflowExtractor;