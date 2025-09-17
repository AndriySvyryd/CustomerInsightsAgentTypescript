import { getBrowserPool } from './browser-pool';
import { retryManager } from './retry-manager';
import type { InsertComment } from '@shared/schema';

interface XAPITweet {
  id: string;
  text: string;
  created_at: string;
  author_id: string;
  public_metrics?: {
    retweet_count: number;
    like_count: number;
    reply_count: number;
    quote_count: number;
  };
  context_annotations?: Array<{
    domain: {
      id: string;
      name: string;
      description: string;
    };
    entity: {
      id: string;
      name: string;
      description: string;
    };
  }>;
}

interface XAPIUser {
  id: string;
  username: string;
  name: string;
  public_metrics?: {
    followers_count: number;
    following_count: number;
    tweet_count: number;
    listed_count: number;
  };
}

interface XAPIResponse {
  data?: XAPITweet[];
  includes?: {
    users?: XAPIUser[];
  };
  meta?: {
    result_count: number;
    next_token?: string;
  };
  errors?: Array<{
    title: string;
    detail: string;
    type: string;
  }>;
}

interface ExtractedTweet {
  username: string;
  content: string;
  timestamp: string | null;
  tweetUrl: string | null;
  metrics?: {
    likes?: number;
    retweets?: number;
    replies?: number;
  };
}

interface RateLimitConfig {
  maxRetries: number;
  baseDelay: number;
  maxDelay: number;
  jitterRange: number;
}

interface CircuitBreakerConfig {
  failureThreshold: number;
  recoveryTimeout: number;
  monitoringPeriod: number;
}

class CircuitBreaker {
  private failures = 0;
  private lastFailureTime = 0;
  private state: 'closed' | 'open' | 'half-open' = 'closed';

  constructor(private config: CircuitBreakerConfig) {}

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
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    this.failures = 0;
    this.state = 'closed';
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
    
    if (this.failures >= this.config.failureThreshold) {
      this.state = 'open';
    }
  }

  getState(): string {
    return this.state;
  }
}

export class TwitterExtractor {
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

  private languageDetectionBatch: string[] = [];
  private batchTimer?: NodeJS.Timeout;
  private readonly BATCH_SIZE = 10;
  private readonly BATCH_TIMEOUT = 5000; // 5 seconds

  async extractTweets(url: string, sessionId: string): Promise<InsertComment[]> {
    return this.circuitBreaker.execute(async () => {
      // Check if X API Bearer Token is available
      const bearerToken = process.env.X_BEARER_TOKEN;
      if (bearerToken) {
        console.log('[Twitter Extractor] Using X API for real-time tweet extraction');
        try {
          return await this.extractTweetsViaAPI(url, sessionId);
        } catch (error) {
          console.warn('[Twitter Extractor] X API extraction failed, falling back to browser extraction:', error instanceof Error ? error.message : String(error));
          // Fall back to browser extraction if API fails
        }
      } else {
        console.log('[Twitter Extractor] No X API Bearer Token found, using browser extraction');
      }
      
      // Browser extraction fallback
      const browserPool = getBrowserPool();
      const browserSupported = await browserPool.isBrowserSupported();
      if (!browserSupported) {
        console.warn('Browser functionality unavailable, using fallback Twitter extraction');
        return this.extractTweetsFallback(url, sessionId);
      }
      
      try {
        return this.extractTweetsInternal(url, sessionId);
      } catch (error) {
        console.warn('Browser extraction failed, falling back to basic method:', error instanceof Error ? error.message : String(error));
        return this.extractTweetsFallback(url, sessionId);
      }
    });
  }

  private async extractTweetsInternal(url: string, sessionId: string): Promise<InsertComment[]> {
    const browserPool = getBrowserPool();
    const { page, releasePage } = await browserPool.acquirePage();

    try {
      console.log(`Extracting tweets from: ${url}`);
      
      // Navigate with retry logic
      await this.navigateWithRetry(page, url);

      // Wait for initial content to load
      try {
        await page.waitForSelector('article[data-testid="tweet"]', { 
          timeout: 15000,
          visible: true 
        });
      } catch (error) {
        console.warn('Initial tweet selector not found, attempting alternative selectors');
        
        // Try alternative selectors
        const alternatives = [
          '[data-testid="tweetText"]',
          '[data-testid="tweet"]',
          'article[role="article"]'
        ];

        let found = false;
        for (const selector of alternatives) {
          try {
            await page.waitForSelector(selector, { timeout: 5000 });
            found = true;
            break;
          } catch (e) {
            continue;
          }
        }

        if (!found) {
          throw new Error('No tweets found on page - may be rate limited or blocked');
        }
      }

      // Handle potential login/consent walls
      await this.handleLoginWalls(page);

      // Perform controlled scrolling to load more tweets
      const extractedTweets = await this.performControlledScrolling(page);

      // Convert to InsertComment format with optimized language detection
      const comments = await this.convertToComments(extractedTweets, url, sessionId);

      console.log(`Successfully extracted ${comments.length} tweets from ${url}`);
      return comments;

    } finally {
      await releasePage();
    }
  }

  private async navigateWithRetry(page: any, url: string): Promise<void> {
    for (let attempt = 0; attempt <= this.rateLimitConfig.maxRetries; attempt++) {
      try {
        await page.goto(url, {
          waitUntil: 'networkidle2',
          timeout: 30000
        });
        return; // Success, exit retry loop
      } catch (error) {
        if (attempt === this.rateLimitConfig.maxRetries) {
          throw new Error(`Failed to navigate to ${url} after ${this.rateLimitConfig.maxRetries + 1} attempts: ${error}`);
        }

        const delay = this.calculateBackoffDelay(attempt);
        console.warn(`Navigation attempt ${attempt + 1} failed for ${url}, retrying in ${delay}ms:`, error instanceof Error ? error.message : String(error));
        await this.sleep(delay);
      }
    }
  }

  private calculateBackoffDelay(attempt: number): number {
    const exponentialDelay = this.rateLimitConfig.baseDelay * Math.pow(2, attempt);
    const clampedDelay = Math.min(exponentialDelay, this.rateLimitConfig.maxDelay);
    
    // Add jitter to avoid thundering herd
    const jitter = clampedDelay * this.rateLimitConfig.jitterRange * Math.random();
    return Math.floor(clampedDelay + jitter);
  }

  private async handleLoginWalls(page: any): Promise<void> {
    try {
      // Check for common login/consent prompts and try to dismiss them
      const selectors = [
        '[data-testid="app-bar-close"]', // Close button
        '[data-testid="xMigrationBottomBar"] button', // Migration bar close
        '[aria-label="Close"]', // Generic close
        '[data-testid="BottomBar"] button', // Bottom bar close
      ];

      for (const selector of selectors) {
        try {
          const element = await page.$(selector);
          if (element) {
            await element.click();
            await this.sleep(1000);
            console.log(`Dismissed modal/popup using selector: ${selector}`);
          }
        } catch (e) {
          // Ignore errors for optional cleanup
        }
      }

      // Check if we hit a login wall
      const loginIndicators = [
        '[data-testid="loginButton"]',
        '[data-testid="signup"]',
        'text=Sign in to X'
      ];

      for (const indicator of loginIndicators) {
        try {
          const element = await page.$(indicator);
          if (element) {
            console.warn('Detected login wall - extraction may be limited');
            break;
          }
        } catch (e) {
          // Continue checking
        }
      }
    } catch (error) {
      console.warn('Error handling login walls:', error);
      // Don't throw - continue with extraction
    }
  }

  private async performControlledScrolling(page: any): Promise<ExtractedTweet[]> {
    const extractedTweets = new Set<string>(); // Use Set to avoid duplicates
    const tweetData: ExtractedTweet[] = [];
    
    let previousTweetCount = 0;
    let scrollAttempts = 0;
    const maxScrolls = 15; // Limit scrolling to avoid infinite loops
    const maxStagnantAttempts = 3;
    let stagnantAttempts = 0;

    while (scrollAttempts < maxScrolls && stagnantAttempts < maxStagnantAttempts) {
      // Extract tweets from current view
      const currentTweets = await this.extractTweetsFromCurrentView(page);
      
      // Add new unique tweets
      let newTweetsAdded = 0;
      for (const tweet of currentTweets) {
        const tweetKey = `${tweet.username}-${tweet.content.substring(0, 50)}`;
        if (!extractedTweets.has(tweetKey)) {
          extractedTweets.add(tweetKey);
          tweetData.push(tweet);
          newTweetsAdded++;
        }
      }

      console.log(`Scroll ${scrollAttempts + 1}: Found ${currentTweets.length} tweets, ${newTweetsAdded} new, total unique: ${tweetData.length}`);

      // Check if we're getting new content
      if (tweetData.length === previousTweetCount) {
        stagnantAttempts++;
        console.log(`No new tweets found, stagnant attempts: ${stagnantAttempts}`);
      } else {
        stagnantAttempts = 0; // Reset if we found new content
      }

      previousTweetCount = tweetData.length;

      // Break if we have enough tweets
      if (tweetData.length >= 50) {
        console.log('Reached target tweet count, stopping scroll');
        break;
      }

      // Scroll down with smooth scrolling
      await this.performSmartScroll(page);
      
      // Wait for new content to load
      await this.sleep(2000);
      scrollAttempts++;
    }

    console.log(`Scrolling completed. Total unique tweets extracted: ${tweetData.length}`);
    return tweetData;
  }

  private async performSmartScroll(page: any): Promise<void> {
    try {
      // Perform smooth, human-like scrolling
      await page.evaluate(() => {
        return new Promise<void>((resolve) => {
          let totalHeight = 0;
          const distance = 300; // Scroll distance per step
          const timer = setInterval(() => {
            const scrollHeight = document.body.scrollHeight;
            window.scrollBy(0, distance);
            totalHeight += distance;

            // Stop if we've scrolled a reasonable amount or hit bottom
            if (totalHeight >= scrollHeight || totalHeight >= 2000) {
              clearInterval(timer);
              resolve();
            }
          }, 100);
        });
      });
    } catch (error) {
      console.warn('Error during smart scroll:', error);
    }
  }

  private async extractTweetsFromCurrentView(page: any): Promise<ExtractedTweet[]> {
    try {
      return await page.evaluate(() => {
        const tweets: ExtractedTweet[] = [];
        const tweetElements = document.querySelectorAll('article[data-testid="tweet"]');
        
        for (let i = 0; i < tweetElements.length; i++) {
          const tweet = tweetElements[i];
          
          try {
            // Extract username with multiple fallbacks
            let username = 'anonymous';
            const usernameSelectors = [
              '[data-testid="User-Name"] span',
              '[data-testid="User-Names"] span:first-child',
              '[data-testid="User-Names"] a span',
              'a[role="link"] span span'
            ];
            
            for (const selector of usernameSelectors) {
              const element = tweet.querySelector(selector);
              if (element && element.textContent && element.textContent.trim()) {
                username = element.textContent.trim();
                break;
              }
            }

            // Extract tweet content with fallbacks
            let content = '';
            const contentSelectors = [
              '[data-testid="tweetText"]',
              '[data-testid="tweet"] span[lang]',
              'div[lang] span'
            ];

            for (const selector of contentSelectors) {
              const element = tweet.querySelector(selector);
              if (element && element.textContent && element.textContent.trim()) {
                content = element.textContent.trim();
                break;
              }
            }

            // Skip if no content found
            if (!content || content.length < 10) continue;

            // Extract timestamp
            let timestamp: string | null = null;
            const timeElement = tweet.querySelector('time');
            if (timeElement) {
              timestamp = timeElement.getAttribute('datetime');
            }

            // Extract tweet URL
            let tweetUrl: string | null = null;
            const linkElement = tweet.querySelector('a[href*="/status/"]');
            if (linkElement) {
              const href = linkElement.getAttribute('href');
              tweetUrl = href ? `https://twitter.com${href}` : null;
            }

            // Extract metrics (optional)
            const metrics: { likes?: number; retweets?: number; replies?: number } = {};
            
            // Extract like count
            const likeElement = tweet.querySelector('[data-testid="like"] span, [data-testid="Unlike"] span');
            if (likeElement && likeElement.textContent) {
              const likeText = likeElement.textContent.trim();
              const likeCount = parseInt(likeText.replace(/[,K]/g, '')) || 0;
              metrics.likes = likeCount;
            }

            // Extract retweet count
            const retweetElement = tweet.querySelector('[data-testid="retweet"] span, [data-testid="unretweet"] span');
            if (retweetElement && retweetElement.textContent) {
              const retweetText = retweetElement.textContent.trim();
              const retweetCount = parseInt(retweetText.replace(/[,K]/g, '')) || 0;
              metrics.retweets = retweetCount;
            }

            tweets.push({
              username,
              content,
              timestamp,
              tweetUrl,
              metrics
            });

          } catch (error) {
            console.warn('Error extracting individual tweet:', error);
          }
        }
        
        return tweets;
      });
    } catch (error) {
      console.error('Error extracting tweets from current view:', error);
      return [];
    }
  }

  private async convertToComments(tweets: ExtractedTweet[], sourceUrl: string, sessionId: string): Promise<InsertComment[]> {
    const comments: InsertComment[] = [];
    
    // Batch language detection to optimize costs
    const contents = tweets.map(tweet => tweet.content);
    const languageCodes = await this.batchDetectLanguages(contents);

    for (let i = 0; i < tweets.length; i++) {
      const tweet = tweets[i];
      const languageCode = languageCodes[i] || 'en';

      comments.push({
        sessionId,
        sourceUrl,
        anchorUrl: tweet.tweetUrl || sourceUrl,
        username: tweet.username,
        content: tweet.content,
        datePosted: tweet.timestamp ? new Date(tweet.timestamp) : undefined,
        languageCode,
        website: 'twitter',
        metadata: {
          extractedAt: new Date().toISOString(),
          extractionMethod: 'puppeteer-pooled',
          metrics: tweet.metrics,
          circuitBreakerState: this.circuitBreaker.getState()
        }
      });
    }

    return comments;
  }

  private async batchDetectLanguages(contents: string[]): Promise<string[]> {
    if (contents.length === 0) return [];

    console.log('[Twitter Extractor] Using cost-optimized heuristic language detection for batch processing');
    
    // Use heuristic detection only - no OpenAI calls to save costs
    const results: string[] = [];

    for (let i = 0; i < contents.length; i++) {
      const content = contents[i];
      const heuristicLang = this.detectLanguageHeuristic(content);
      results[i] = heuristicLang; // detectLanguageHeuristic now always returns a language code
    }

    return results;
  }

  private detectLanguageHeuristic(content: string): string {
    // Simple heuristic-based language detection to save costs
    const text = content.toLowerCase();
    
    // English indicators
    if (/\b(the|and|is|are|was|were|have|has|will|would|could|should|this|that)\b/.test(text)) {
      return 'en';
    }
    
    // Spanish indicators
    if (/\b(el|la|es|son|y|de|en|un|una|que|con|por|como|pero)\b/.test(text)) {
      return 'es';
    }
    
    // French indicators
    if (/\b(le|la|les|est|sont|et|de|dans|un|une|que|avec|pour|comme|mais)\b/.test(text)) {
      return 'fr';
    }
    
    // German indicators
    if (/\b(der|die|das|ist|sind|und|von|in|ein|eine|dass|mit|für|wie|aber)\b/.test(text)) {
      return 'de';
    }
    
    // Portuguese indicators  
    if (/\b(o|a|os|as|é|são|e|de|em|um|uma|que|com|para|como|mas)\b/.test(text)) {
      return 'pt';
    }
    
    // Japanese indicators (basic detection)
    if (/[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf]/.test(text)) {
      return 'ja';
    }
    
    // Arabic indicators
    if (/[\u0600-\u06ff]/.test(text)) {
      return 'ar';
    }
    
    // Korean indicators
    if (/[\uac00-\ud7af]/.test(text)) {
      return 'ko';
    }
    
    // Russian indicators
    if (/[\u0400-\u04ff]/.test(text)) {
      return 'ru';
    }
    
    // Default to English for social media content
    return 'en';
  }

  private async detectLanguagesBatch(contents: string[]): Promise<string[]> {
    // Cost-optimized heuristic detection only - no OpenAI calls
    console.log('[Twitter Extractor] Using cost-optimized heuristic batch language detection');
    return contents.map(content => this.detectLanguageHeuristic(content));
  }

  private async extractTweetsViaAPI(url: string, sessionId: string): Promise<InsertComment[]> {
    // Check quota before making request
    const canMakeRequest = await retryManager.trackRequest('twitter');
    if (!canMakeRequest) {
      const quotaDelay = retryManager.calculateQuotaDelay('twitter');
      console.warn(`[Twitter Extractor] Quota exceeded, delaying request by ${quotaDelay}ms`);
      throw new Error(`Twitter API quota exceeded. Please wait ${Math.round(quotaDelay / 1000)} seconds before retrying.`);
    }

    const bearerToken = process.env.X_BEARER_TOKEN;
    if (!bearerToken) {
      throw new Error('X_BEARER_TOKEN environment variable is required for X API access');
    }

    console.log(`[Twitter Extractor] Extracting tweets via X API from: ${url}`);

    // Extract search query from URL or use generic search
    const searchQuery = this.extractSearchQueryFromUrl(url);
    console.log(`[Twitter Extractor] Using search query: ${searchQuery}`);

    // Make API request to X API v2
    const apiUrl = 'https://api.twitter.com/2/tweets/search/recent';
    const params = new URLSearchParams({
      query: searchQuery,
      max_results: '50', // Maximum allowed for basic access
      'tweet.fields': 'created_at,public_metrics,context_annotations,author_id',
      'user.fields': 'username,name,public_metrics',
      expansions: 'author_id'
    });

    const response = await fetch(`${apiUrl}?${params}`, {
      headers: {
        'Authorization': `Bearer ${bearerToken}`,
        'Content-Type': 'application/json'
      }
    });

    // Enhanced rate limit detection for Twitter API
    if (response.status === 429) {
      const resetTime = response.headers.get('x-rate-limit-reset');
      const remaining = response.headers.get('x-rate-limit-remaining');
      const limit = response.headers.get('x-rate-limit-limit');
      
      console.warn(`[Twitter Extractor] Rate limited - Limit: ${limit}, Remaining: ${remaining}, Reset: ${resetTime}`);
      throw new Error(`Twitter API rate limit exceeded (429). Remaining: ${remaining}/${limit}`);
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[Twitter Extractor] X API request failed (${response.status}):`, errorText);
      
      // Check for usage cap exceeded specifically
      if (errorText.includes('UsageCapExceeded') || errorText.includes('usage-capped')) {
        throw new Error(`X API monthly usage cap exceeded. The service will resume when the quota resets.`);
      }
      
      throw new Error(`X API request failed: ${response.status} ${response.statusText}`);
    }

    const data: XAPIResponse = await response.json();
    
    if (data.errors && data.errors.length > 0) {
      console.warn('[Twitter Extractor] X API returned errors:', data.errors);
      
      // Check for usage cap errors in the API response
      const usageCapError = data.errors.find(error => 
        error.title?.includes('UsageCapExceeded') || 
        error.detail?.includes('usage cap') ||
        error.detail?.includes('Monthly product cap')
      );
      
      if (usageCapError) {
        throw new Error(`X API monthly usage cap exceeded: ${usageCapError.detail}`);
      }
    }

    if (!data.data || data.data.length === 0) {
      console.log('[Twitter Extractor] No tweets found for search query');
      return [];
    }

    // Create user lookup map
    const userMap = new Map<string, XAPIUser>();
    if (data.includes?.users) {
      for (const user of data.includes.users) {
        userMap.set(user.id, user);
      }
    }

    // Convert X API tweets to InsertComment format
    const comments: InsertComment[] = [];
    for (const tweet of data.data) {
      const user = userMap.get(tweet.author_id);
      const languageCode = this.detectLanguageHeuristic(tweet.text);

      comments.push({
        sessionId,
        sourceUrl: url,
        anchorUrl: `https://twitter.com/i/status/${tweet.id}`,
        username: user?.username || `user_${tweet.author_id}`,
        content: tweet.text,
        datePosted: tweet.created_at ? new Date(tweet.created_at) : undefined,
        languageCode,
        website: 'twitter',
        metadata: {
          extractedAt: new Date().toISOString(),
          extractionMethod: 'x_api_v2',
          tweetId: tweet.id,
          authorId: tweet.author_id,
          metrics: tweet.public_metrics ? {
            likes: tweet.public_metrics.like_count,
            retweets: tweet.public_metrics.retweet_count,
            replies: tweet.public_metrics.reply_count,
            quotes: tweet.public_metrics.quote_count
          } : undefined,
          userMetrics: user?.public_metrics ? {
            followers: user.public_metrics.followers_count,
            following: user.public_metrics.following_count,
            tweets: user.public_metrics.tweet_count
          } : undefined,
          contextAnnotations: tweet.context_annotations
        }
      });
    }

    console.log(`[Twitter Extractor] Successfully extracted ${comments.length} tweets via X API`);
    return comments;
  }

  private extractSearchQueryFromUrl(url: string): string {
    try {
      const urlObj = new URL(url);
      
      // Extract from Twitter search URLs
      if (urlObj.pathname.includes('/search') && urlObj.searchParams.has('q')) {
        const query = urlObj.searchParams.get('q') || '';
        // Simplify complex queries for better API results
        const simplified = query.split(' ').slice(0, 3).join(' OR ');
        console.log(`[Twitter Extractor] Simplified search query from "${query}" to "${simplified}"`);
        return simplified;
      }
      
      // Extract hashtags from URLs
      const hashtagMatch = url.match(/#([a-zA-Z0-9_]+)/);
      if (hashtagMatch) {
        return `#${hashtagMatch[1]}`;
      }
      
      // Extract username from profile URLs
      const usernameMatch = url.match(/twitter\.com\/([a-zA-Z0-9_]+)/);
      if (usernameMatch && usernameMatch[1] !== 'search' && usernameMatch[1] !== 'i') {
        return `from:${usernameMatch[1]}`;
      }
      
      // Default to a simple generic search
      return 'AI OR chatbot OR bot'; // Simple search for AI/bot content
    } catch (error) {
      console.warn('[Twitter Extractor] Failed to parse URL for search query:', error);
      return 'AI OR bot';
    }
  }

  private async extractTweetsFallback(url: string, sessionId: string): Promise<InsertComment[]> {
    console.log(`Twitter extraction fallback triggered for URL: ${url}`);
    
    // Instead of storing a fallback comment, throw an error so the crawl item is marked as failed
    // This will be properly tracked in the source progress as a failed source
    throw new Error(`Twitter content extraction is temporarily unavailable due to system limitations. Browser-based extraction requires additional dependencies.`);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Method to get extractor statistics
  getStats(): {
    circuitBreakerState: string;
    pendingBatchItems: number;
  } {
    return {
      circuitBreakerState: this.circuitBreaker.getState(),
      pendingBatchItems: this.languageDetectionBatch.length
    };
  }
}

// Singleton instance for reuse
let twitterExtractorInstance: TwitterExtractor | null = null;

export const getTwitterExtractor = (): TwitterExtractor => {
  if (!twitterExtractorInstance) {
    twitterExtractorInstance = new TwitterExtractor();
  }
  return twitterExtractorInstance;
};