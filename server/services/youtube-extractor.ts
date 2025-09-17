import { getBrowserPool } from './browser-pool';
import { retryManager } from './retry-manager';
import type { InsertComment } from '@shared/schema';

interface ExtractedYouTubeComment {
  username: string;
  content: string;
  timestamp: string | null;
  commentId: string | null;
  isReply: boolean;
  likeCount?: number;
  channelHandle?: string;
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

export class YoutubeExtractor {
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

  async extractComments(url: string, sessionId: string): Promise<InsertComment[]> {
    console.log(`[YouTube Extractor] Starting extraction for URL: ${url}`);
    return this.circuitBreaker.execute(async () => {
      const browserPool = getBrowserPool();
      
      console.log(`[YouTube Extractor] Checking browser support...`);
      const browserSupported = await browserPool.isBrowserSupported();
      console.log(`[YouTube Extractor] Browser supported: ${browserSupported}`);
      
      if (!browserSupported) {
        console.warn('[YouTube Extractor] Browser functionality unavailable, using YouTube Data API fallback');
        return this.extractCommentsFallback(url, sessionId);
      }
      
      try {
        console.log(`[YouTube Extractor] Attempting browser-based extraction`);
        return this.extractCommentsInternal(url, sessionId);
      } catch (error) {
        console.warn('[YouTube Extractor] Browser extraction failed, falling back to YouTube Data API:', error instanceof Error ? error.message : String(error));
        return this.extractCommentsFallback(url, sessionId);
      }
    });
  }

  private async extractCommentsInternal(url: string, sessionId: string): Promise<InsertComment[]> {
    const browserPool = getBrowserPool();
    const { page, releasePage } = await browserPool.acquirePage();

    try {
      console.log(`Extracting YouTube comments from: ${url}`);
      
      // Navigate with retry logic
      await this.navigateWithRetry(page, url);

      // Wait for page to load and handle potential consent/cookie banners
      await this.handleConsentBanners(page);

      // Detect page type and handle accordingly
      const pageType = await this.detectYouTubePageType(page);
      console.log(`Detected YouTube page type: ${pageType}`);

      let finalComments: ExtractedYouTubeComment[] = [];

      if (pageType === 'search') {
        // Navigate from search results to video pages and extract comments
        finalComments = await this.handleSearchResultsPage(page, sessionId);
      } else if (pageType === 'watch') {
        // Direct comment extraction from video page
        finalComments = await this.extractFromVideoPage(page);
      } else {
        console.warn(`Unsupported YouTube page type: ${pageType}. Attempting fallback extraction.`);
        finalComments = await this.extractFromVideoPage(page);
      }

      // Extract keywords once for the entire session to improve efficiency
      const keywords = this.extractKeywordsFromUrl(url);
      
      // Extract video ID if possible for proper comment linking
      const extractedVideoId = this.extractVideoId(url) || undefined;
      
      // Convert to InsertComment format with centralized keyword filtering
      const comments = await this.convertToComments(finalComments, url, sessionId, keywords, extractedVideoId);

      console.log(`Successfully extracted ${comments.length} YouTube comments from ${url}`);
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

  private async detectYouTubePageType(page: any): Promise<'search' | 'watch' | 'shorts' | 'channel' | 'unknown'> {
    try {
      const url = await page.url();
      
      // Direct URL pattern matching first
      if (url.includes('/watch?v=')) {
        return 'watch';
      } else if (url.includes('/results?search_query=')) {
        return 'search';
      } else if (url.includes('/shorts/')) {
        return 'shorts';
      } else if (url.includes('/channel/') || url.includes('/@')) {
        return 'channel';
      }

      // Fallback to DOM-based detection
      await this.sleep(2000); // Wait for page to load

      const pageIndicators = await page.evaluate(() => {
        return {
          hasSearchResults: !!document.querySelector('ytd-video-renderer, ytd-search'),
          hasVideoPlayer: !!document.querySelector('#movie_player, .html5-video-player'),
          hasComments: !!document.querySelector('#comments, ytd-comments'),
          hasChannelInfo: !!document.querySelector('ytd-channel-header-renderer'),
          hasShortsPlayer: !!document.querySelector('#shorts-player')
        };
      });

      if (pageIndicators.hasShortsPlayer) {
        return 'shorts';
      } else if (pageIndicators.hasVideoPlayer && pageIndicators.hasComments) {
        return 'watch';
      } else if (pageIndicators.hasSearchResults) {
        return 'search';
      } else if (pageIndicators.hasChannelInfo) {
        return 'channel';
      } else {
        return 'unknown';
      }
    } catch (error) {
      console.warn('Error detecting YouTube page type:', error);
      return 'unknown';
    }
  }

  private async handleSearchResultsPage(page: any, sessionId: string): Promise<ExtractedYouTubeComment[]> {
    try {
      console.log('Handling YouTube search results page');
      
      // Wait for search results to load
      await page.waitForSelector('ytd-video-renderer', { timeout: 10000 });
      
      // Get video URLs from search results
      const videoUrls = await page.evaluate(() => {
        const videoElements = document.querySelectorAll('ytd-video-renderer a#video-title');
        const urls: string[] = [];
        
        for (let i = 0; i < Math.min(videoElements.length, 5); i++) { // Limit to first 5 videos
          const element = videoElements[i] as HTMLAnchorElement;
          if (element?.href) {
            urls.push(element.href);
          }
        }
        
        return urls;
      });

      console.log(`Found ${videoUrls.length} video URLs from search results`);
      
      if (videoUrls.length === 0) {
        console.warn('No video URLs found in search results');
        return [];
      }

      // Extract comments from multiple videos
      const allComments: ExtractedYouTubeComment[] = [];
      
      for (let i = 0; i < Math.min(videoUrls.length, 3); i++) { // Process max 3 videos
        try {
          const videoUrl = videoUrls[i];
          console.log(`Navigating to video ${i + 1}: ${videoUrl}`);
          
          await this.navigateWithRetry(page, videoUrl);
          await this.handleConsentBanners(page);
          
          const videoComments = await this.extractFromVideoPage(page);
          allComments.push(...videoComments);
          
          console.log(`Extracted ${videoComments.length} comments from video ${i + 1}`);
          
          // Add delay between video extractions
          await this.sleep(2000);
          
        } catch (error) {
          console.warn(`Error extracting from video ${i + 1}:`, error);
          // Continue with next video
        }
      }

      console.log(`Total comments extracted from search results: ${allComments.length}`);
      return allComments;
      
    } catch (error) {
      console.error('Error handling search results page:', error);
      return [];
    }
  }

  private async extractFromVideoPage(page: any): Promise<ExtractedYouTubeComment[]> {
    try {
      // Scroll to load comments section
      await this.scrollToComments(page);

      // Wait for comments to load
      try {
        await page.waitForSelector('#comments', { 
          timeout: 10000,
          visible: true 
        });
      } catch (error) {
        console.warn('Comments section not found immediately, trying alternative approach');
        
        // Try alternative approach - scroll more and wait
        await this.performSmartScroll(page, 3000);
        
        try {
          await page.waitForSelector('ytd-comment-thread-renderer', { 
            timeout: 10000 
          });
        } catch (altError) {
          console.warn('No comments found after alternative approach');
          return [];
        }
      }

      // Perform controlled scrolling to load more comments
      return await this.performControlledScrolling(page);
      
    } catch (error) {
      console.error('Error extracting from video page:', error);
      return [];
    }
  }

  private async handleConsentBanners(page: any): Promise<void> {
    try {
      // Handle YouTube consent/cookie banners
      const consentSelectors = [
        'button[aria-label="Accept all"]',
        'button[aria-label="Accept the use of cookies and other data for the purposes described"]',
        '[jsaction*="accept"]',
        'ytd-button-renderer[aria-label*="accept" i]',
        'c-wiz div[role="button"]',
        'form[action*="consent"] button[type="submit"]'
      ];

      for (const selector of consentSelectors) {
        try {
          const element = await page.$(selector);
          if (element) {
            await element.click();
            await this.sleep(2000);
            console.log(`Clicked consent banner with selector: ${selector}`);
            break;
          }
        } catch (e) {
          // Continue trying other selectors
        }
      }

      // Additional wait for page to settle after consent handling
      await this.sleep(1000);
    } catch (error) {
      console.warn('Error handling consent banners:', error);
      // Don't throw - continue with extraction
    }
  }

  private async scrollToComments(page: any): Promise<void> {
    try {
      // Scroll down to load the comments section
      await page.evaluate(() => {
        return new Promise<void>((resolve) => {
          let totalHeight = 0;
          const distance = 400;
          const timer = setInterval(() => {
            const scrollHeight = document.body.scrollHeight;
            window.scrollBy(0, distance);
            totalHeight += distance;

            // Look for comments section or stop after reasonable scroll
            const commentsSection = document.querySelector('#comments, ytd-comments');
            if (commentsSection || totalHeight >= scrollHeight || totalHeight >= 5000) {
              clearInterval(timer);
              resolve();
            }
          }, 200);
        });
      });

      await this.sleep(2000); // Wait for content to load
    } catch (error) {
      console.warn('Error scrolling to comments:', error);
    }
  }

  private async performControlledScrolling(page: any): Promise<ExtractedYouTubeComment[]> {
    const extractedComments = new Set<string>(); // Use Set to avoid duplicates
    const commentData: ExtractedYouTubeComment[] = [];
    
    let previousCommentCount = 0;
    let scrollAttempts = 0;
    const maxScrolls = 10; // Limit scrolling to avoid infinite loops
    const maxStagnantAttempts = 3;
    let stagnantAttempts = 0;

    while (scrollAttempts < maxScrolls && stagnantAttempts < maxStagnantAttempts) {
      // Extract comments from current view
      const currentComments = await this.extractCommentsFromCurrentView(page);
      
      // Add new unique comments
      let newCommentsAdded = 0;
      for (const comment of currentComments) {
        const commentKey = `${comment.username}-${comment.content.substring(0, 50)}`;
        if (!extractedComments.has(commentKey)) {
          extractedComments.add(commentKey);
          commentData.push(comment);
          newCommentsAdded++;
        }
      }

      console.log(`Scroll ${scrollAttempts + 1}: Found ${currentComments.length} comments, ${newCommentsAdded} new, total unique: ${commentData.length}`);

      // Check if we're getting new content
      if (commentData.length === previousCommentCount) {
        stagnantAttempts++;
        console.log(`No new comments found, stagnant attempts: ${stagnantAttempts}`);
      } else {
        stagnantAttempts = 0; // Reset if we found new content
      }

      previousCommentCount = commentData.length;

      // Break if we have enough comments
      if (commentData.length >= 30) {
        console.log('Reached target comment count, stopping scroll');
        break;
      }

      // Scroll down in comments section specifically
      await this.scrollInCommentsSection(page);
      
      // Wait for new content to load
      await this.sleep(3000);
      scrollAttempts++;
    }

    console.log(`Scrolling completed. Total unique YouTube comments extracted: ${commentData.length}`);
    return commentData;
  }

  private async scrollInCommentsSection(page: any): Promise<void> {
    try {
      await page.evaluate(() => {
        // Try to scroll within the comments section specifically
        const commentsSection = document.querySelector('#comments');
        if (commentsSection) {
          commentsSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        
        // Also scroll the main page
        window.scrollBy(0, 800);
        
        // Try to click "Show more" button if it exists
        const showMoreButton = document.querySelector('ytd-button-renderer[aria-label*="Show more"], [aria-label*="Show more replies"]');
        if (showMoreButton) {
          (showMoreButton as HTMLElement).click();
        }
      });
    } catch (error) {
      console.warn('Error scrolling in comments section:', error);
    }
  }

  private async performSmartScroll(page: any, scrollDistance: number = 800): Promise<void> {
    try {
      await page.evaluate((distance: number) => {
        return new Promise<void>((resolve) => {
          let totalHeight = 0;
          const scrollStep = 200;
          const timer = setInterval(() => {
            window.scrollBy(0, scrollStep);
            totalHeight += scrollStep;

            if (totalHeight >= distance) {
              clearInterval(timer);
              resolve();
            }
          }, 100);
        });
      }, scrollDistance);
    } catch (error) {
      console.warn('Error during smart scroll:', error);
    }
  }

  private async extractCommentsFromCurrentView(page: any): Promise<ExtractedYouTubeComment[]> {
    try {
      return await page.evaluate(() => {
        const comments: ExtractedYouTubeComment[] = [];
        
        // Updated selectors for YouTube's current structure
        const commentSelectors = [
          'ytd-comment-thread-renderer',
          'ytd-comment-renderer',
          '#comment'
        ];

        let commentElements: NodeListOf<Element> | null = null;

        // Try different selectors
        for (const selector of commentSelectors) {
          const elements = document.querySelectorAll(selector);
          if (elements.length > 0) {
            commentElements = elements;
            break;
          }
        }

        if (!commentElements || commentElements.length === 0) {
          return comments;
        }

        for (let i = 0; i < commentElements.length; i++) {
          const commentElement = commentElements[i];
          
          try {
            // Extract username with multiple fallbacks
            let username = 'anonymous';
            const usernameSelectors = [
              '#author-text span',
              'ytd-comment-renderer #author-text',
              '.style-scope.ytd-comment-renderer span[dir="auto"]',
              'a[href*="/channel/"] span',
              'a[href*="/@"] span'
            ];
            
            for (const selector of usernameSelectors) {
              const element = commentElement.querySelector(selector);
              if (element?.textContent?.trim()) {
                username = element.textContent.trim();
                break;
              }
            }

            // Extract comment content with fallbacks
            let content = '';
            const contentSelectors = [
              '#content-text',
              'ytd-comment-renderer #content-text',
              '.style-scope.ytd-expandable-comment-renderer',
              '#comment-content span[dir="auto"]',
              '.comment-renderer-content span'
            ];

            for (const selector of contentSelectors) {
              const element = commentElement.querySelector(selector);
              if (element?.textContent?.trim()) {
                content = element.textContent.trim();
                break;
              }
            }

            // Skip if no meaningful content found
            if (!content || content.length < 5) continue;

            // Extract timestamp
            let timestamp: string | null = null;
            const timeSelectors = [
              'ytd-comment-renderer #published-time-text a',
              '.published-time-text a',
              'a[href*="#"][dir="auto"]'
            ];

            for (const selector of timeSelectors) {
              const element = commentElement.querySelector(selector);
              if (element?.textContent?.trim()) {
                const timeText = element.textContent.trim();
                // Convert relative time to approximate date
                timestamp = this.parseRelativeTime(timeText);
                break;
              }
            }

            // Extract like count
            let likeCount = 0;
            const likeSelectors = [
              '#vote-count-middle',
              '.style-scope.ytd-comment-action-buttons-renderer span[aria-label*="like"]',
              'span[aria-label*="likes"]'
            ];

            for (const selector of likeSelectors) {
              const element = commentElement.querySelector(selector);
              if (element?.textContent?.trim()) {
                const likeText = element.textContent.trim();
                likeCount = parseInt(likeText.replace(/[^0-9]/g, '')) || 0;
                break;
              }
            }

            // Check if this is a reply
            const isReply = commentElement.closest('ytd-comment-replies-renderer') !== null;

            // Extract comment ID if available
            let commentId: string | null = null;
            const commentIdElement = commentElement.querySelector('[data-cid]');
            if (commentIdElement) {
              commentId = commentIdElement.getAttribute('data-cid');
            }

            comments.push({
              username,
              content,
              timestamp,
              commentId,
              isReply,
              likeCount
            });

          } catch (error) {
            console.warn('Error extracting individual YouTube comment:', error);
          }
        }
        
        return comments;
      });
    } catch (error) {
      console.error('Error extracting YouTube comments from current view:', error);
      return [];
    }
  }

  private parseRelativeTime(timeText: string): string {
    // Convert relative times like "2 hours ago", "3 days ago" to ISO string
    const now = new Date();
    const lowerTime = timeText.toLowerCase();
    
    if (lowerTime.includes('second')) {
      const seconds = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setSeconds(now.getSeconds() - seconds);
    } else if (lowerTime.includes('minute')) {
      const minutes = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setMinutes(now.getMinutes() - minutes);
    } else if (lowerTime.includes('hour')) {
      const hours = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setHours(now.getHours() - hours);
    } else if (lowerTime.includes('day')) {
      const days = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setDate(now.getDate() - days);
    } else if (lowerTime.includes('week')) {
      const weeks = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setDate(now.getDate() - (weeks * 7));
    } else if (lowerTime.includes('month')) {
      const months = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setMonth(now.getMonth() - months);
    } else if (lowerTime.includes('year')) {
      const years = parseInt(lowerTime.match(/\d+/)?.[0] || '0');
      now.setFullYear(now.getFullYear() - years);
    }
    
    return now.toISOString();
  }

  private async convertToComments(
    youtubeComments: ExtractedYouTubeComment[], 
    sourceUrl: string, 
    sessionId: string,
    keywords?: string[], // Pre-computed keywords to avoid re-parsing URL
    videoId?: string // Video ID for proper comment link construction
  ): Promise<InsertComment[]> {
    console.log(`[YouTube Extractor] Converting ${youtubeComments.length} YouTube comments to InsertComment format`);
    
    // Extract keywords once if not provided
    const searchKeywords = keywords || this.extractKeywordsFromUrl(sourceUrl);
    console.log(`[YouTube Extractor] Using keywords for filtering: [${searchKeywords.join(', ')}]`);
    
    const comments: InsertComment[] = [];
    let filteredOutCount = 0;
    
    // Batch language detection to optimize costs
    const contents = youtubeComments.map(comment => comment.content);
    const languageCodes = await this.batchDetectLanguages(contents);

    for (let i = 0; i < youtubeComments.length; i++) {
      const ytComment = youtubeComments[i];
      const languageCode = languageCodes[i] || 'en';

      // Apply keyword filtering centrally for both browser and API paths
      if (!this.containsRelevantKeywords(ytComment.content, sourceUrl, searchKeywords)) {
        filteredOutCount++;
        continue;
      }

      // Construct proper comment link with video ID and comment ID
      let anchorUrl = sourceUrl;
      if (ytComment.commentId && videoId) {
        anchorUrl = `https://www.youtube.com/watch?v=${videoId}&lc=${ytComment.commentId}`;
      } else if (ytComment.commentId) {
        // Fallback: try to extract video ID from sourceUrl or use current format
        const extractedVideoId = this.extractVideoId(sourceUrl);
        if (extractedVideoId) {
          anchorUrl = `https://www.youtube.com/watch?v=${extractedVideoId}&lc=${ytComment.commentId}`;
        } else {
          anchorUrl = `${sourceUrl}&lc=${ytComment.commentId}`;
        }
      }

      comments.push({
        sessionId,
        sourceUrl,
        anchorUrl,
        username: ytComment.username,
        content: ytComment.content,
        datePosted: ytComment.timestamp ? new Date(ytComment.timestamp) : undefined,
        languageCode,
        website: 'youtube',
        metadata: {
          extractedAt: new Date().toISOString(),
          extractionMethod: 'puppeteer-pooled',
          isReply: ytComment.isReply,
          likeCount: ytComment.likeCount,
          commentId: ytComment.commentId,
          circuitBreakerState: this.circuitBreaker.getState(),
          keywordFiltered: true,
          filterKeywords: searchKeywords
        }
      });
    }

    console.log(`[YouTube Extractor] Filtering results: ${comments.length} comments kept, ${filteredOutCount} filtered out`);
    return comments;
  }

  private async batchDetectLanguages(contents: string[]): Promise<string[]> {
    if (contents.length === 0) return [];

    console.log('[YouTube Extractor] Using cost-optimized heuristic language detection for batch processing');
    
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
    
    // Default to English for YouTube content
    return 'en';
  }

  private containsRelevantKeywords(commentText: string, sourceUrl: string, keywords?: string[]): boolean {
    // Use provided keywords or extract from URL (for backward compatibility)
    const searchKeywords = keywords || this.extractKeywordsFromUrl(sourceUrl);
    if (searchKeywords.length === 0) {
      // If no keywords can be extracted, include all comments as fallback
      return true;
    }

    const lowerText = commentText.toLowerCase();
    
    // Check if comment contains any of the search keywords
    // Use partial matches for better coverage (e.g., "framework" matches "Entity Framework")
    for (const keyword of searchKeywords) {
      const lowerKeyword = keyword.toLowerCase();
      if (lowerText.includes(lowerKeyword)) {
        return true;
      }
    }

    return false;
  }

  private extractKeywordsFromUrl(url: string): string[] {
    try {
      console.log(`[YouTube Extractor] Extracting keywords from URL: ${url}`);
      
      // Extract search query from YouTube URL
      const urlObj = new URL(url);
      let searchQuery = '';
      
      if (url.includes('/results?search_query=')) {
        searchQuery = urlObj.searchParams.get('search_query') || '';
      } else if (url.includes('/watch?v=')) {
        // For direct video URLs, check if there's a search query in the referrer
        // or if the URL contains search-related parameters
        const qParam = urlObj.searchParams.get('q');
        if (qParam) {
          searchQuery = qParam;
        } else {
          console.log('[YouTube Extractor] Direct video URL detected, will include all comments');
          return []; // Will fall back to including all comments
        }
      }

      if (!searchQuery) {
        console.log('[YouTube Extractor] No search query found in URL');
        return [];
      }

      console.log(`[YouTube Extractor] Raw search query: ${searchQuery}`);

      // Properly decode the search query first
      const decodedQuery = decodeURIComponent(searchQuery);
      console.log(`[YouTube Extractor] Decoded search query: ${decodedQuery}`);

      // Parse and clean the search terms - split on various delimiters
      const keywords = decodedQuery
        .split(/[\s+%20\+,;|&]/) // Split on spaces, encoded spaces, plus signs, commas, semicolons, pipes, ampersands
        .map(keyword => keyword.trim())
        .filter(keyword => keyword.length > 2) // Filter out very short words
        .filter(keyword => !['and', 'or', 'the', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'is', 'are', 'was', 'were', 'how', 'what', 'when', 'where', 'why', 'who'].includes(keyword.toLowerCase()));

      console.log(`[YouTube Extractor] Extracted keywords: [${keywords.join(', ')}]`);
      return keywords;
    } catch (error) {
      console.warn('[YouTube Extractor] Failed to extract keywords from URL:', error);
      return [];
    }
  }

  private async detectLanguagesBatch(contents: string[]): Promise<string[]> {
    // Cost-optimized heuristic detection only - no OpenAI calls
    console.log('[YouTube Extractor] Using cost-optimized heuristic batch language detection');
    return contents.map(content => this.detectLanguageHeuristic(content));
  }

  private async extractCommentsFallback(url: string, sessionId: string): Promise<InsertComment[]> {
    // Check quota before making request
    const canMakeRequest = await retryManager.trackRequest('youtube');
    if (!canMakeRequest) {
      const quotaDelay = retryManager.calculateQuotaDelay('youtube');
      console.warn(`[YouTube Extractor] Quota exceeded, delaying request by ${quotaDelay}ms`);
      throw new Error(`YouTube API quota exceeded. Please wait ${Math.round(quotaDelay / 1000)} seconds before retrying.`);
    }
    console.log(`[YouTube Extractor] Using YouTube Data API fallback for URL: ${url}`);
    
    try {
      // Check if this is a search results URL or a specific video URL
      const videoId = this.extractVideoId(url);
      console.log(`[YouTube Extractor] Extracted video ID: ${videoId}`);
      
      if (videoId) {
        // Direct video URL - extract comments directly
        console.log(`[YouTube Extractor] Attempting to extract comments via YouTube API for video: ${videoId}`);
        const comments = await this.extractCommentsViaAPI(videoId, sessionId, url);
        console.log(`[YouTube Extractor] Successfully extracted ${comments.length} comments via API`);
        if (comments.length > 0) {
          console.log(`[YouTube Extractor] Sample comment: ${comments[0].content.slice(0, 100)}...`);
        }
        return comments;
      } else if (url.includes('/results?search_query=')) {
        // Search results URL - first find videos, then extract comments
        console.log(`[YouTube Extractor] Processing search results URL`);
        return await this.extractCommentsFromSearch(url, sessionId);
      } else {
        throw new Error('Could not extract video ID from URL and URL is not a search query');
      }
    } catch (error) {
      console.error('[YouTube Extractor] YouTube API extraction failed:', error instanceof Error ? error.message : String(error));
      
      // Create a fallback comment explaining the limitation
      const fallbackComment: InsertComment = {
        sessionId,
        sourceUrl: url,
        anchorUrl: url,
        username: 'system',
        content: `YouTube comment extraction is temporarily unavailable. This could be due to API limitations, private videos, or disabled comments. The research will continue with other available data sources like Reddit and Stack Overflow.`,
        datePosted: new Date(),
        languageCode: 'en',
        website: 'youtube',
        metadata: {
          extractedAt: new Date().toISOString(),
          extractionMethod: 'fallback',
          reason: 'api_unavailable'
        }
      };
      
      console.log(`[YouTube Extractor] Returning fallback placeholder comment`);
      return [fallbackComment];
    }
  }

  private async extractCommentsFromSearch(searchUrl: string, sessionId: string): Promise<InsertComment[]> {
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) {
      throw new Error('YouTube API key not configured');
    }

    // Extract search query from URL
    const urlParams = new URL(searchUrl);
    const searchQuery = urlParams.searchParams.get('search_query');
    if (!searchQuery) {
      throw new Error('Could not extract search query from URL');
    }

    console.log(`Searching YouTube for videos related to: ${searchQuery}`);

    try {
      // First, search for videos using YouTube Search API
      const searchApiUrl = `https://www.googleapis.com/youtube/v3/search?key=${apiKey}&part=snippet&q=${encodeURIComponent(searchQuery)}&type=video&maxResults=5&order=relevance`;
      
      const searchResponse = await fetch(searchApiUrl);
      if (!searchResponse.ok) {
        throw new Error(`YouTube Search API error: ${searchResponse.status}`);
      }

      const searchData: any = await searchResponse.json();
      
      if (!searchData.items || searchData.items.length === 0) {
        throw new Error('No videos found for search query');
      }

      console.log(`Found ${searchData.items.length} videos for search query: ${searchQuery}`);

      // Extract comments from the first few videos
      const allComments: InsertComment[] = [];
      const maxVideos = Math.min(3, searchData.items.length); // Limit to 3 videos to avoid excessive API usage

      for (let i = 0; i < maxVideos; i++) {
        const video = searchData.items[i];
        const videoId = video.id.videoId;
        const videoTitle = video.snippet.title;
        // Preserve the original search URL to maintain keyword context
        const videoUrl = searchUrl; // Use original search URL instead of direct video URL
        
        console.log(`Extracting comments from video: ${videoTitle} (${videoId})`);

        try {
          const videoComments = await this.extractCommentsViaAPI(videoId, sessionId, videoUrl);
          // Add video title metadata to all comments
          const enrichedComments = videoComments.map(comment => ({
            ...comment,
            metadata: {
              ...((comment.metadata && typeof comment.metadata === 'object') ? comment.metadata : {}),
              videoTitle: videoTitle,
              sourceType: 'youtube_api'
            }
          }));
          allComments.push(...enrichedComments);
          
          // Add delay between video comment extractions
          if (i < maxVideos - 1) {
            await this.sleep(2000);
          }
        } catch (videoError) {
          console.warn(`Failed to extract comments from video ${videoId}:`, videoError instanceof Error ? videoError.message : String(videoError));
          // Continue with next video instead of failing completely
        }
      }

      if (allComments.length === 0) {
        throw new Error('No comments could be extracted from any videos');
      }

      console.log(`Successfully extracted ${allComments.length} total comments from ${maxVideos} videos`);
      return allComments;

    } catch (error) {
      console.error('Error in YouTube search and comment extraction:', error);
      throw error;
    }
  }

  private extractVideoId(url: string): string | null {
    // Extract video ID from various YouTube URL formats
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
      /youtube\.com\/.*[?&]v=([^&\n?#]+)/
    ];
    
    for (const pattern of patterns) {
      const match = url.match(pattern);
      if (match) {
        return match[1];
      }
    }
    
    return null;
  }

  private async extractCommentsViaAPI(videoId: string, sessionId: string, sourceUrl: string): Promise<InsertComment[]> {
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) {
      throw new Error('YouTube API key not configured');
    }

    // Extract keywords once for the entire API extraction session
    const keywords = this.extractKeywordsFromUrl(sourceUrl);
    console.log(`[YouTube Extractor] API extraction using keywords: [${keywords.join(', ')}]`);

    const extractedComments: ExtractedYouTubeComment[] = [];
    let nextPageToken: string | null = null;
    let totalFetched = 0;
    const maxComments = 100; // Limit to avoid excessive API usage

    try {
      do {
        const apiUrl = `https://www.googleapis.com/youtube/v3/commentThreads?key=${apiKey}&textFormat=plainText&part=snippet&videoId=${videoId}&maxResults=50${nextPageToken ? `&pageToken=${nextPageToken}` : ''}`;
        
        const response = await fetch(apiUrl);
        
        if (!response.ok) {
          if (response.status === 403) {
            const errorData: any = await response.json().catch(() => ({}));
            if (errorData.error?.errors?.[0]?.reason === 'commentsDisabled') {
              throw new Error('Comments are disabled for this video');
            }
            throw new Error('API access denied - check quota or permissions');
          }
          throw new Error(`YouTube API error: ${response.status}`);
        }

        const data: any = await response.json();
        
        if (!data.items || data.items.length === 0) {
          break;
        }

        for (const item of data.items) {
          const snippet = item.snippet.topLevelComment.snippet;
          
          // Use textOriginal for better quality text content (fixes HTML entities and formatting)
          const commentContent = snippet.textOriginal || snippet.textDisplay;
          
          // Convert to ExtractedYouTubeComment format to use centralized filtering
          const youtubeComment: ExtractedYouTubeComment = {
            username: snippet.authorDisplayName || 'anonymous',
            content: commentContent,
            timestamp: snippet.publishedAt,
            commentId: item.snippet.topLevelComment.id,
            isReply: false,
            likeCount: snippet.likeCount || 0,
            channelHandle: snippet.authorChannelId?.value
          };
          
          extractedComments.push(youtubeComment);

          totalFetched++;
          if (totalFetched >= maxComments) {
            break;
          }
        }

        nextPageToken = data.nextPageToken;
        
        // Add delay between API requests to be respectful
        if (nextPageToken && totalFetched < maxComments) {
          await this.sleep(1000);
        }

      } while (nextPageToken && totalFetched < maxComments);

      console.log(`[YouTube Extractor] Retrieved ${extractedComments.length} raw comments from API, applying centralized filtering...`);
      
      // Apply centralized filtering and language detection via convertToComments
      const filteredComments = await this.convertToComments(extractedComments, sourceUrl, sessionId, keywords, videoId);
      
      // Update metadata to indicate API extraction
      const finalComments = filteredComments.map(comment => ({
        ...comment,
        metadata: {
          ...((comment.metadata && typeof comment.metadata === 'object') ? comment.metadata : {}),
          extractionMethod: 'youtube_api'
        }
      }));

      console.log(`Successfully extracted ${finalComments.length} YouTube comments via API for video ${videoId}`);
      return finalComments;

    } catch (error) {
      console.error('Error fetching YouTube comments via API:', error);
      throw error;
    }
  }


  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Method to get extractor statistics
  getStats(): {
    circuitBreakerState: string;
  } {
    return {
      circuitBreakerState: this.circuitBreaker.getState()
    };
  }
}

// Singleton instance for reuse
let youtubeExtractorInstance: YoutubeExtractor | null = null;

export const getYoutubeExtractor = (): YoutubeExtractor => {
  if (!youtubeExtractorInstance) {
    youtubeExtractorInstance = new YoutubeExtractor();
  }
  return youtubeExtractorInstance;
};