import { Worker } from "worker_threads";
import { storage } from "../storage";
import { vectorDbService } from "./vectordb";
import { openaiService } from "./openai";
import { getTwitterExtractor } from "./twitter-extractor";
import { getYoutubeExtractor } from "./youtube-extractor";
import { StackOverflowExtractor } from "./stackoverflow-extractor";
import { retryManager } from "./retry-manager";
import { googleSearchService } from "./googleSearch";
import type { ResearchSession, InsertCrawlQueue, CustomDomain } from "@shared/schema";
import path from "path";
import { fileURLToPath } from "url";

interface CrawlUpdate {
  type: 'progress' | 'comment' | 'error' | 'complete' | 'retry_status' | 'rate_limit_status';
  sessionId: string;
  data: any;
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

export class CrawlerService {
  private activeWorkers = new Map<string, Worker[]>();
  private maxWorkers = 4;
  private sessionProgress = new Map<string, {
    totalComments: number;
    pagesCrawled: number;
    lastActiveWebsite?: string;
  }>();
  private stackoverflowExtractor = new StackOverflowExtractor();
  
  // Throttling for rate limit status broadcasts
  private rateLimitBroadcastTimers = new Map<string, NodeJS.Timeout>();
  private lastRateLimitBroadcast = new Map<string, number>();
  private readonly RATE_LIMIT_BROADCAST_INTERVAL_MS = 5000; // 5 seconds

  // Helper method to broadcast retry status updates
  private async broadcastRetryStatus(sessionId: string, onUpdate: (update: CrawlUpdate) => void): Promise<void> {
    const cooldownStatuses = await retryManager.getAllCooldownStatuses(sessionId);
    onUpdate({
      type: 'retry_status',
      sessionId,
      data: { cooldowns: cooldownStatuses }
    });
  }

  // Enhanced method to broadcast comprehensive rate limiting status
  private async broadcastRateLimitStatus(sessionId: string, onUpdate: (update: CrawlUpdate) => void, websites?: string[]): Promise<void> {
    const session = await storage.getResearchSession(sessionId);
    const allWebsites = websites || session?.websites || ['reddit', 'twitter', 'youtube', 'stackoverflow'];
    
    const rateLimitStatuses: RateLimitStatus[] = [];
    
    for (const website of allWebsites) {
      // Get quota usage information
      const quotaUsage = retryManager.getQuotaUsage(website);
      const config = retryManager.getConfigForWebsite(website);
      
      // Get cooldown information
      const cooldownInfo = await retryManager.getCooldownTimeRemaining(sessionId, website);
      const cooldownData = await storage.getCrawlCooldown(sessionId, website);
      
      const status: RateLimitStatus = {
        website,
        isLimited: cooldownInfo > 0 || (quotaUsage ? retryManager.calculateQuotaDelay(website) > 0 : false),
        quotaUsage: quotaUsage ? {
          requestsThisMinute: quotaUsage.requestsThisMinute,
          requestsThisHour: quotaUsage.requestsThisHour,
          requestsThisDay: quotaUsage.requestsThisDay,
          quotaLimits: config.quotaLimits || {}
        } : undefined,
        cooldownInfo: cooldownData ? {
          state: cooldownData.state,
          timeRemainingMs: cooldownInfo,
          nextRetryAt: cooldownData.nextRetryAt || undefined,
          lastErrorType: cooldownData.lastErrorType || undefined
        } : undefined
      };
      
      rateLimitStatuses.push(status);
    }
    
    onUpdate({
      type: 'rate_limit_status',
      sessionId,
      data: { 
        rateLimitStatuses,
        timestamp: new Date(),
        refreshIntervalMs: 5000 // Suggest UI refresh every 5 seconds for countdown timers
      }
    });
  }

  // Throttled rate limit status broadcast to reduce WebSocket traffic
  private scheduleRateLimitBroadcast(sessionId: string, onUpdate: (update: CrawlUpdate) => void): void {
    const now = Date.now();
    const lastBroadcast = this.lastRateLimitBroadcast.get(sessionId) || 0;
    
    // If enough time has passed since last broadcast, broadcast immediately
    if (now - lastBroadcast > this.RATE_LIMIT_BROADCAST_INTERVAL_MS) {
      this.broadcastRateLimitStatus(sessionId, onUpdate).catch(error => {
        console.error(`[CrawlerService] Error in rate limit broadcast for session ${sessionId}:`, error);
      });
      this.lastRateLimitBroadcast.set(sessionId, now);
      return;
    }
    
    // Otherwise, schedule a broadcast if one isn't already scheduled
    if (!this.rateLimitBroadcastTimers.has(sessionId)) {
      const timeUntilNextBroadcast = this.RATE_LIMIT_BROADCAST_INTERVAL_MS - (now - lastBroadcast);
      
      const timer = setTimeout(() => {
        this.broadcastRateLimitStatus(sessionId, onUpdate).catch(error => {
          console.error(`[CrawlerService] Error in scheduled rate limit broadcast for session ${sessionId}:`, error);
        });
        this.lastRateLimitBroadcast.set(sessionId, Date.now());
        this.rateLimitBroadcastTimers.delete(sessionId);
      }, timeUntilNextBroadcast);
      
      this.rateLimitBroadcastTimers.set(sessionId, timer);
    }
  }

  async startCrawling(
    sessionId: string, 
    session: ResearchSession | any,
    onUpdate: (update: CrawlUpdate) => void
  ): Promise<void> {
    try {
      // Stop any existing crawling for this session
      await this.stopCrawling(sessionId);

      console.log(`Starting crawling for session ${sessionId}: ${session.product}`);

      // Generate initial crawl URLs based on websites and product
      await this.generateCrawlUrls(sessionId, session);

      // Initialize progress tracking for this session
      this.sessionProgress.set(sessionId, {
        totalComments: 0,
        pagesCrawled: 0
      });

      // Start worker threads for parallel crawling
      await this.startWorkers(sessionId, onUpdate);

    } catch (error) {
      console.error('Error starting crawling:', error);
      onUpdate({
        type: 'error',
        sessionId,
        data: { message: 'Failed to start crawling process' }
      });
    }
  }

  private async generateCrawlUrls(sessionId: string, session: any): Promise<void> {
    const { product, websites, customWebsites } = session;
    const safeCustomWebsites = customWebsites || [];
    const crawlItems: InsertCrawlQueue[] = [];

    // Extract keywords using cost-optimized text-based analysis
    const keywords = this.extractKeywordsFromProduct(product);
    
    // Parse synonyms from product input and include all in search terms
    const synonyms = product.split(',').map((synonym: string) => synonym.trim()).filter((synonym: string) => synonym.length > 0);
    const searchTerms = [...synonyms, ...keywords].join(' ');

    for (const website of websites) {
      switch (website) {
        case 'reddit':
          crawlItems.push(
            ...await this.generateRedditUrls(searchTerms, sessionId),
          );
          break;
        case 'twitter':
          crawlItems.push(
            ...this.generateTwitterUrls(searchTerms, sessionId),
          );
          break;
        case 'youtube':
          crawlItems.push(
            ...this.generateYouTubeUrls(searchTerms, sessionId),
          );
          break;
        case 'stackoverflow':
          const stackoverflowUrls = await this.generateStackOverflowUrls(searchTerms, sessionId);
          crawlItems.push(...stackoverflowUrls);
          break;
      }
    }

    console.log(`[DEBUG] About to call generateCustomWebsiteUrls for session ${sessionId}, customWebsites:`, session.customWebsites);
    
    // Add custom websites using Google Search API to find relevant pages
    await this.generateCustomWebsiteUrls(sessionId, session, searchTerms, crawlItems);
    
    console.log(`[DEBUG] After generateCustomWebsiteUrls, crawlItems count: ${crawlItems.length}`);

    // Add all URLs to crawl queue
    for (const item of crawlItems) {
      await storage.addToCrawlQueue(item);
    }

    console.log(`Added ${crawlItems.length} URLs to crawl queue for session ${sessionId}`);
  }

  private async generateRedditUrls(searchTerms: string, sessionId: string): Promise<InsertCrawlQueue[]> {
    try {
      // Get selected subreddits from database
      const selectedSubreddits = await storage.getSelectedSubreddits(sessionId);
      
      const urls: InsertCrawlQueue[] = [];
      
      if (selectedSubreddits.length > 0) {
        // Use selected subreddits to generate URLs
        for (const subreddit of selectedSubreddits) {
          const subredditName = subreddit.subredditName;
          
          // Generate multiple URLs per subreddit for better coverage
          urls.push(
            {
              sessionId,
              url: `https://old.reddit.com/r/${subredditName}/hot/.json?limit=50`,
              website: 'reddit'
            },
            {
              sessionId,
              url: `https://old.reddit.com/r/${subredditName}/top/.json?t=month&limit=50`,
              website: 'reddit'
            },
            {
              sessionId,
              url: `https://old.reddit.com/r/${subredditName}/new/.json?limit=30`,
              website: 'reddit'
            }
          );
        }
      } else {
        // Fallback to popular tech-related subreddits if no selections
        const fallbackSubreddits = this.getFallbackRedditSubreddits(searchTerms);
        
        for (const subredditName of fallbackSubreddits) {
          urls.push(
            {
              sessionId,
              url: `https://old.reddit.com/r/${subredditName}/hot/.json?limit=50`,
              website: 'reddit'
            },
            {
              sessionId,
              url: `https://old.reddit.com/r/${subredditName}/top/.json?t=month&limit=50`,
              website: 'reddit'
            }
          );
        }
      }
      
      return urls;
    } catch (error) {
      console.error('Error generating Reddit URLs:', error);
      // Return fallback URLs if database lookup fails
      const fallbackSubreddits = this.getFallbackRedditSubreddits(searchTerms);
      return fallbackSubreddits.map(subredditName => ({
        sessionId,
        url: `https://old.reddit.com/r/${subredditName}/hot/.json?limit=50`,
        website: 'reddit'
      }));
    }
  }

  private getFallbackRedditSubreddits(searchTerms: string): string[] {
    const terms = searchTerms.toLowerCase();
    const fallbacks: string[] = [];
    
    // Tech-related fallbacks
    if (terms.includes('iphone') || terms.includes('ios')) {
      fallbacks.push('iphone', 'ios', 'apple');
    } else if (terms.includes('android')) {
      fallbacks.push('android', 'androidapps');
    } else if (terms.includes('app') || terms.includes('software')) {
      fallbacks.push('apps', 'software', 'technology');
    } else if (terms.includes('game') || terms.includes('gaming')) {
      fallbacks.push('gaming', 'games');
    } else {
      // General tech fallbacks
      fallbacks.push('technology', 'software', 'apps');
    }
    
    return fallbacks.slice(0, 3); // Limit to avoid too many requests
  }

  private generateTwitterUrls(searchTerms: string, sessionId: string): InsertCrawlQueue[] {
    const encodedSearch = encodeURIComponent(searchTerms);
    return [
      {
        sessionId,
        url: `https://twitter.com/search?q=${encodedSearch}&src=typed_query&f=live`,
        website: 'twitter'
      }
    ];
  }

  private generateYouTubeUrls(searchTerms: string, sessionId: string): InsertCrawlQueue[] {
    const encodedSearch = encodeURIComponent(searchTerms);
    return [
      {
        sessionId,
        url: `https://www.youtube.com/results?search_query=${encodedSearch}&sp=CAI%253D`,
        website: 'youtube'
      }
    ];
  }

  private async generateStackOverflowUrls(searchTerms: string, sessionId: string): Promise<InsertCrawlQueue[]> {
    try {
      // Get the research session to check for StackOverflow tags
      const session = await storage.getResearchSession(sessionId);
      let tags: string[] = [];
      
      // Check if session has stored StackOverflow tags
      if (session?.metadata && typeof session.metadata === 'object' && session.metadata !== null) {
        const metadata = session.metadata as any;
        if (metadata.stackoverflowTags && Array.isArray(metadata.stackoverflowTags)) {
          tags = metadata.stackoverflowTags;
        }
      }
      
      // Fallback: Extract key terms from search if no tags specified
      if (tags.length === 0) {
        const terms = searchTerms.toLowerCase().split(/\s+/);
        const techTerms = terms.filter(term => term.length > 2);
        tags = techTerms.slice(0, 3); // Use up to 3 terms as tags
        
        // Default fallback
        if (tags.length === 0) {
          tags = ['javascript'];
        }
      }
      
      // Generate URLs for API extraction - we'll create a special URL format that our extractor recognizes
      const urls: InsertCrawlQueue[] = [];
      
      // Create a special API URL that our extractor will recognize
      const tagString = tags.join(',');
      urls.push({
        sessionId,
        url: `stackexchange://api/tags/${tagString}`,
        website: 'stackoverflow'
      });
      
      return urls;
    } catch (error) {
      console.warn('Failed to get session metadata for StackOverflow tags, using fallback');
      return [{
        sessionId,
        url: `stackexchange://api/tags/javascript`,
        website: 'stackoverflow'
      }];
    }
  }

  private async generateCustomWebsiteUrls(sessionId: string, session: any, searchTerms: string, crawlItems: InsertCrawlQueue[]): Promise<void> {
    console.log(`[DEBUG] generateCustomWebsiteUrls called for session ${sessionId}`);
    try {
      const { customWebsites } = session;
      const safeCustomWebsites = customWebsites || [];
      
      // Extract custom domains from session metadata
      let customDomains: CustomDomain[] = [];
      
      if (session.metadata && typeof session.metadata === 'object' && session.metadata !== null) {
        const metadata = session.metadata as any;
        if (metadata.customDomains && Array.isArray(metadata.customDomains)) {
          customDomains = metadata.customDomains;
        }
      }
      
      // If no custom domains in metadata, create them from customWebsites
      if (customDomains.length === 0 && safeCustomWebsites.length > 0) {
        console.log(`[Custom Websites] No custom domains in metadata, extracting from URLs`);
        for (const url of safeCustomWebsites) {
          try {
            const parsedUrl = new URL(url);
            customDomains.push({
              originalUrl: url,
              domain: parsedUrl.hostname
            });
          } catch (urlError) {
            console.warn(`[Custom Websites] Skipping invalid URL: ${url}`, urlError instanceof Error ? urlError.message : 'Unknown error');
          }
        }
      }
      
      if (customDomains.length === 0) {
        console.log(`[Custom Websites] No custom domains found for session ${sessionId}`);
        return;
      }
      
      console.log(`[Custom Websites] Processing ${customDomains.length} custom domains with search terms: "${searchTerms}"`);
      
      // Use Google Search API to find relevant pages for each domain
      for (const customDomain of customDomains) {
        const { domain, originalUrl } = customDomain;
        const maxResults = 15; // Limit results per domain
        
        try {
          console.log(`[Custom Websites] Searching for "${searchTerms}" on domain: ${domain}`);
          
          // Use Google Search Service to find relevant pages on this domain
          const foundUrls = await googleSearchService.searchSite(domain, searchTerms, maxResults);
          
          if (foundUrls.length > 0) {
            console.log(`[Custom Websites] Found ${foundUrls.length} URLs on ${domain}`);
            
            // Add each found URL to crawl queue
            for (const url of foundUrls) {
              crawlItems.push({
                sessionId,
                url,
                website: 'custom'
              });
            }
          } else {
            console.log(`[Custom Websites] No relevant URLs found on ${domain}, using original URL as fallback`);
            
            // Fallback: Add original URL if search returns no results
            crawlItems.push({
              sessionId,
              url: originalUrl,
              website: 'custom'
            });
          }
        } catch (searchError) {
          console.warn(`[Custom Websites] Search failed for domain ${domain}:`, searchError instanceof Error ? searchError.message : 'Unknown error');
          
          // Fallback: Add original URL if search fails
          console.log(`[Custom Websites] Adding original URL as fallback: ${originalUrl}`);
          crawlItems.push({
            sessionId,
            url: originalUrl,
            website: 'custom'
          });
        }
        
        // Add small delay between domain searches to be respectful to Google Search API
        if (customDomains.indexOf(customDomain) < customDomains.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000)); // 1 second delay
        }
      }
      
      console.log(`[Custom Websites] Completed processing custom domains, added URLs to crawl queue`);
      
    } catch (error) {
      console.error(`[Custom Websites] Error processing custom websites for session ${sessionId}:`, error);
      
      // Emergency fallback: Add original URLs from customWebsites if they exist
      const { customWebsites } = session;
      const safeCustomWebsites = customWebsites || [];
      
      for (const customUrl of safeCustomWebsites) {
        crawlItems.push({
          sessionId,
          url: customUrl,
          website: 'custom'
        });
      }
    }
  }

  private async startWorkers(sessionId: string, onUpdate: (update: CrawlUpdate) => void): Promise<void> {
    // Temporarily disable worker threads and process in main thread for stability
    console.log(`Starting crawling for session ${sessionId} (main thread)`);
    
    try {
      // Start the crawling process in the main thread
      this.processCrawlQueue(sessionId, onUpdate).catch(error => {
        console.error('Crawling process error:', error);
        onUpdate({
          type: 'error',
          sessionId,
          data: { message: 'Crawling process failed', error: error.message }
        });
      });
    } catch (error) {
      console.error('Failed to start crawling process:', error);
      onUpdate({
        type: 'error',
        sessionId,
        data: { message: 'Failed to start crawling process', error: error instanceof Error ? error.message : String(error) }
      });
    }
  }

  private async processCrawlQueue(sessionId: string, onUpdate: (update: CrawlUpdate) => void): Promise<void> {
    let hasProcessableItems = true;
    let consecutiveFailures = 0;
    const maxConsecutiveFailures = 5;

    while (hasProcessableItems && consecutiveFailures < maxConsecutiveFailures) {
      try {
        const crawlItem = await storage.getNextCrawlItem(sessionId);
        
        if (!crawlItem) {
          // No more items to process - generate embeddings for all comments
          console.log(`Crawling completed, generating embeddings for session ${sessionId}...`);
          
          try {
            await this.generateEmbeddingsForSession(sessionId, onUpdate);
            
            // Deduplicate Reddit comments after crawling and embedding generation
            console.log(`Deduplicating Reddit comments for session ${sessionId}...`);
            try {
              const duplicatesRemoved = await storage.deduplicateRedditComments(sessionId);
              console.log(`Removed ${duplicatesRemoved} duplicate Reddit comments for session ${sessionId}`);
              
              if (duplicatesRemoved > 0) {
                onUpdate({
                  type: 'progress',
                  sessionId,
                  data: { 
                    message: `Removed ${duplicatesRemoved} duplicate Reddit comments`,
                    duplicatesRemoved 
                  }
                });
              }
            } catch (deduplicationError) {
              console.error(`Failed to deduplicate Reddit comments for session ${sessionId}:`, deduplicationError);
              // Don't fail the entire process - just log the error and continue
              onUpdate({
                type: 'error',
                sessionId,
                data: { 
                  message: 'Reddit comment deduplication failed but crawling completed',
                  error: deduplicationError instanceof Error ? deduplicationError.message : String(deduplicationError)
                }
              });
            }
            
            await storage.updateResearchSession(sessionId, { status: 'completed' });
            
            onUpdate({
              type: 'complete',
              sessionId,
              data: { message: 'Crawling and embedding generation completed successfully' }
            });
          } catch (error) {
            console.error('Failed to generate embeddings:', error);
            onUpdate({
              type: 'error',
              sessionId,
              data: { message: 'Embedding generation failed', error: error instanceof Error ? error.message : String(error) }
            });
          }
          
          hasProcessableItems = false;
          break;
        }

        // Send progress update
        onUpdate({
          type: 'progress',
          sessionId,
          data: { currentUrl: crawlItem.url, website: crawlItem.website }
        });
        
        // Schedule throttled rate limiting status broadcast to reduce WebSocket traffic
        this.scheduleRateLimitBroadcast(sessionId, onUpdate);

        // Check if website is in cooldown before attempting to crawl
        const cooldownBefore = await storage.getCrawlCooldown(sessionId, crawlItem.website);
        const isInCooldown = await retryManager.isWebsiteInCooldown(sessionId, crawlItem.website);
        const cooldownAfter = await storage.getCrawlCooldown(sessionId, crawlItem.website);
        
        // If cooldown was cleared, broadcast the update
        if (cooldownBefore && cooldownBefore.state !== 'idle' && (!cooldownAfter || cooldownAfter.state === 'idle')) {
          console.log(`Cooldown expired for ${crawlItem.website}`);
          await this.broadcastRetryStatus(sessionId, onUpdate);
        }
        
        if (isInCooldown) {
          const timeRemaining = await retryManager.getCooldownTimeRemaining(sessionId, crawlItem.website);
          console.log(`Skipping ${crawlItem.website} - in cooldown for ${Math.round(timeRemaining / 1000)}s`);
          
          onUpdate({
            type: 'progress',
            sessionId,
            data: { 
              skippedUrl: crawlItem.url,
              website: crawlItem.website,
              reason: 'cooldown',
              cooldownRemainingMs: timeRemaining
            }
          });
          
          // Add small delay before checking next item
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }

        try {
          // Handle StackOverflow synthetic URLs specially
          if (crawlItem.website === 'stackoverflow' && crawlItem.url.startsWith('stackexchange://api/tags/')) {
            console.log(`[Crawler] Processing StackOverflow API extraction with tags from: ${crawlItem.url}`);
            const tagsString = crawlItem.url.replace('stackexchange://api/tags/', '');
            const tags = tagsString.split(',').map(tag => tag.trim()).filter(tag => tag.length > 0);
            
            if (tags.length > 0) {
              console.log(`[Crawler] Starting StackOverflow extraction for tags: ${tags.join(', ')}`);
              const extractedComments = await this.stackoverflowExtractor.extractContent(tags, sessionId, 20);
              console.log(`[Crawler] Found ${extractedComments.length} comments from StackOverflow API with tags: ${tags.join(', ')}`);
              
              // Save comments to database
              let savedComments = 0;
              for (const comment of extractedComments) {
                try {
                  const savedComment = await storage.createComment(comment);
                  savedComments++;
                  console.log(`[Crawler] Saved StackOverflow comment: ${comment.content.substring(0, 100)}...`);
                  
                  // Notify about new comment
                  onUpdate({
                    type: 'comment',
                    sessionId,
                    data: savedComment
                  });
                } catch (error) {
                  console.error('[Crawler] Error saving StackOverflow comment:', error);
                }
              }

              // Mark as processed on success
              await storage.markCrawlItemProcessed(crawlItem.id);
              console.log(`[Crawler] Marked StackOverflow crawl item as processed`);
              
              console.log(`[Crawler] Extracted ${extractedComments.length} StackOverflow comments, saved ${savedComments}`);
              
              // Update progress
              const progress = this.sessionProgress.get(sessionId) || { totalComments: 0, pagesCrawled: 0 };
              progress.pagesCrawled++;
              progress.totalComments += savedComments;
              this.sessionProgress.set(sessionId, progress);

              // Update session stats
              await storage.updateResearchSession(sessionId, {
                pagesCrawled: progress.pagesCrawled,
                totalComments: progress.totalComments
              });
              console.log(`[Crawler] Updated session stats: ${savedComments} comments, ${progress.pagesCrawled} pages`);

              onUpdate({
                type: 'progress',
                sessionId,
                data: { 
                  currentUrl: crawlItem.url,
                  website: crawlItem.website,
                  pagesCrawled: progress.pagesCrawled,
                  totalComments: progress.totalComments
                }
              });
              
              consecutiveFailures = 0;
              continue; // Skip the normal HTTP crawling
            } else {
              console.warn('[Crawler] No valid tags found in StackOverflow synthetic URL');
              await storage.markCrawlItemFailed(crawlItem.id);
              continue;
            }
          }
          
          // Perform normal web crawling for other websites  
          console.log(`Crawling: ${crawlItem.url}`);
          const extractedComments = await this.crawlUrl(crawlItem.url, crawlItem.website, sessionId);
          
          // Save comments to database
          let savedComments = 0;
          for (const comment of extractedComments) {
            try {
              const savedComment = await storage.createComment(comment);
              savedComments++;
              
              // Notify about new comment
              onUpdate({
                type: 'comment',
                sessionId,
                data: savedComment
              });
            } catch (error) {
              console.error('Error saving comment:', error);
            }
          }

          // Mark as processed on success
          await storage.markCrawlItemProcessed(crawlItem.id);
          
          console.log(`Extracted ${extractedComments.length} comments from ${crawlItem.url}, saved ${savedComments}`);
          
          // Update progress
          const progress = this.sessionProgress.get(sessionId) || { totalComments: 0, pagesCrawled: 0 };
          progress.pagesCrawled++;
          progress.totalComments += savedComments;
          this.sessionProgress.set(sessionId, progress);

          // Update session stats
          await storage.updateResearchSession(sessionId, {
            pagesCrawled: progress.pagesCrawled,
            totalComments: progress.totalComments
          });

          onUpdate({
            type: 'progress',
            sessionId,
            data: { 
              completedUrl: crawlItem.url,
              pagesCrawled: progress.pagesCrawled,
              totalComments: progress.totalComments
            }
          });

          // Reset consecutive failures on success
          consecutiveFailures = 0;

        } catch (crawlError) {
          console.error(`Error crawling ${crawlItem.url}:`, crawlError);
          
          // Extract HTTP status code if available
          let statusCode: number | undefined;
          if (crawlError instanceof Error && crawlError.message.includes('HTTP ')) {
            const statusMatch = crawlError.message.match(/HTTP (\d+)/);
            if (statusMatch) {
              statusCode = parseInt(statusMatch[1]);
            }
          }

          // Handle error through retry manager
          await retryManager.handleFailedCrawl(
            crawlItem.id,
            sessionId,
            crawlItem.website,
            crawlError as Error,
            crawlItem.retryCount || 0,
            statusCode
          );

          // Send error update with retry information
          const retryResult = await retryManager.shouldRetry(
            sessionId,
            crawlItem.website,
            crawlError as Error,
            crawlItem.retryCount || 0,
            statusCode
          );

          onUpdate({
            type: 'error',
            sessionId,
            data: { 
              url: crawlItem.url,
              website: crawlItem.website,
              error: crawlError instanceof Error ? crawlError.message : String(crawlError),
              willRetry: retryResult.shouldRetry,
              nextRetryAt: retryResult.nextRetryAt,
              errorType: retryResult.errorType
            }
          });

          // Always broadcast updated retry status after error handling
          await this.broadcastRetryStatus(sessionId, onUpdate);
          
          // Also schedule throttled rate limiting status broadcast
          this.scheduleRateLimitBroadcast(sessionId, onUpdate);

          consecutiveFailures++;
        }

        // Add delay between requests
        await new Promise(resolve => setTimeout(resolve, 1000));
        
      } catch (error) {
        console.error('Error processing crawl item:', error);
        onUpdate({
          type: 'error',
          sessionId,
          data: { message: 'Error processing crawl item', error: error instanceof Error ? error.message : String(error) }
        });
        
        // Continue processing other items even if one fails
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }

  async stopCrawling(sessionId: string): Promise<void> {
    // Clean up progress tracking and active workers
    this.sessionProgress.delete(sessionId);
    this.activeWorkers.delete(sessionId);
    
    // Clean up throttling timers to prevent memory leaks
    const timer = this.rateLimitBroadcastTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.rateLimitBroadcastTimers.delete(sessionId);
    }
    this.lastRateLimitBroadcast.delete(sessionId);
  }

  async pauseCrawling(sessionId: string): Promise<void> {
    await this.stopCrawling(sessionId);
    await storage.updateResearchSession(sessionId, { status: 'paused' });
  }

  async resumeCrawling(sessionId: string, onUpdate: (update: CrawlUpdate) => void): Promise<void> {
    const session = await storage.getResearchSession(sessionId);
    if (session) {
      await storage.updateResearchSession(sessionId, { status: 'active' });
      await this.startWorkers(sessionId, onUpdate);
    }
  }

  // Web crawling methods
  private async crawlUrl(url: string, website: string, sessionId: string): Promise<any[]> {
    try {
      let response: Response;
      
      // Handle Reddit specifically with OAuth authentication
      if (website === 'reddit') {
        const { redditAuth } = await import('./reddit-auth');
        
        try {
          console.log('[Reddit Extractor] Using OAuth authentication for Reddit API');
          response = await redditAuth.makeAuthenticatedRequest(url);
          
          if (!response.ok) {
            if (response.status === 403) {
              throw new Error('Reddit API access denied. OAuth authentication may have failed or credentials may be invalid.');
            } else if (response.status === 429) {
              throw new Error('Reddit API rate limit exceeded. The request will be retried automatically.');
            } else {
              throw new Error(`Reddit API error: HTTP ${response.status}`);
            }
          }
          
          console.log('[Reddit Extractor] Successfully received authenticated JSON response');
          
        } catch (error) {
          console.error('[Reddit Extractor] OAuth authentication failed:', error);
          throw new Error(`Reddit API access denied (HTTP 403). This may be due to rate limiting or authentication requirements. The app will continue with other data sources.`);
        }
      } else {
        // For other websites, use standard fetch
        response = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.5',
            'Accept-Encoding': 'gzip, deflate',
            'Connection': 'keep-alive',
            'Upgrade-Insecure-Requests': '1',
          },
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
      }

      const contentType = response.headers.get('content-type') || '';
      let content: string | any;
      
      if (contentType.includes('application/json')) {
        content = await response.json();
      } else {
        content = await response.text();
      }
      
      const comments: any[] = [];

      // Basic comment extraction based on website
      switch (website) {
        case 'reddit':
          comments.push(...await this.extractRedditComments(content, url, sessionId));
          break;
        case 'twitter':
          const twitterExtractor = getTwitterExtractor();
          comments.push(...await twitterExtractor.extractTweets(url, sessionId));
          break;
        case 'youtube':
          const youtubeExtractor = getYoutubeExtractor();
          comments.push(...await youtubeExtractor.extractComments(url, sessionId));
          break;
        case 'stackoverflow':
          // Use StackExchange API-based extraction instead of HTML parsing
          const stackoverflowComments = await this.extractStackOverflowWithAPI(url, sessionId);
          comments.push(...stackoverflowComments);
          break;
        default:
          comments.push(...await this.extractGenericComments(content as string, url, website, sessionId));
          break;
      }

      return comments;
    } catch (error) {
      console.error(`Error crawling ${url}:`, error);
      return [];
    }
  }

  private async extractStackOverflowWithAPI(url: string, sessionId: string): Promise<any[]> {
    try {
      console.log(`[Crawler] Using StackExchange API for StackOverflow extraction: ${url}`);
      
      // Extract tags from the URL or session data
      // For now, extract from URL if it's a tagged URL
      const tags = this.extractTagsFromUrl(url);
      
      if (tags.length === 0) {
        console.warn('[Crawler] No tags found for StackOverflow extraction, using generic tech tags');
        return [];
      }
      
      return await this.stackoverflowExtractor.extractContent(tags, sessionId, 20);
    } catch (error) {
      console.error('[Crawler] StackOverflow API extraction failed:', error instanceof Error ? error.message : String(error));
      return [];
    }
  }

  private extractTagsFromUrl(url: string): string[] {
    // Handle our special API URL format
    if (url.startsWith('stackexchange://api/tags/')) {
      const tagString = url.replace('stackexchange://api/tags/', '');
      return tagString.split(',').map(tag => tag.trim()).filter(tag => tag.length > 0);
    }
    
    // Extract tags from StackOverflow tagged URL (legacy support)
    const taggedMatch = url.match(/\/questions\/tagged\/([^?]+)/);
    if (taggedMatch) {
      const tagString = decodeURIComponent(taggedMatch[1]);
      return tagString.split('+').map(tag => tag.trim()).filter(tag => tag.length > 0);
    }
    
    // Default fallback tags if URL doesn't contain specific tags
    return ['javascript']; // Default to common tech tag
  }

  private async extractRedditComments(content: string | any, url: string, sessionId: string): Promise<any[]> {
    const comments: any[] = [];
    
    try {
      // Handle JSON format from Reddit API
      if (typeof content === 'object' && content.data) {
        const posts = content.data.children || [];
        
        for (const post of posts.slice(0, 30)) { // Limit to 30 posts per page
          const postData = post.data;
          
          if (!postData.title || !postData.selftext) continue;
          
          // Extract post content (self-text or title)
          const postContent = postData.selftext || postData.title;
          if (postContent.length > 10 && postContent !== '[deleted]' && postContent !== '[removed]') {
            // Cost optimization: Using default language code to avoid OpenAI API costs
            const languageCode = 'en';
            
            comments.push({
              sessionId,
              sourceUrl: url,
              anchorUrl: `https://reddit.com${postData.permalink}`,
              username: postData.author || 'anonymous',
              content: postContent,
              datePosted: postData.created_utc ? new Date(postData.created_utc * 1000) : undefined,
              languageCode,
              website: 'reddit',
              metadata: { 
                extractedAt: new Date().toISOString(),
                score: postData.score,
                numComments: postData.num_comments,
                subreddit: postData.subreddit
              }
            });
          }
          
          // Also extract top-level comments if available
          if (postData.comments && Array.isArray(postData.comments)) {
            for (const comment of postData.comments.slice(0, 10)) { // Limit comments per post
              if (comment.body && comment.body !== '[deleted]' && comment.body !== '[removed]') {
                // Cost optimization: Using default language code to avoid OpenAI API costs
                const languageCode = 'en';
                
                comments.push({
                  sessionId,
                  sourceUrl: url,
                  anchorUrl: `https://reddit.com${comment.permalink || postData.permalink}`,
                  username: comment.author || 'anonymous',
                  content: comment.body,
                  datePosted: comment.created_utc ? new Date(comment.created_utc * 1000) : undefined,
                  languageCode,
                  website: 'reddit',
                  metadata: { 
                    extractedAt: new Date().toISOString(),
                    score: comment.score,
                    parentId: comment.parent_id,
                    subreddit: postData.subreddit
                  }
                });
              }
            }
          }
        }
      } else if (typeof content === 'string') {
        // Fallback to HTML parsing for non-JSON responses
        const commentPattern = /<div[^>]*data-testid="comment"[^>]*>[\s\S]*?<\/div>/g;
        const userPattern = /data-testid="comment_author_link"[^>]*>([^<]+)</;
        const contentPattern = /<div[^>]*data-testid="comment"[^>]*>[\s\S]*?<p[^>]*>(.*?)<\/p>/;
        const timestampPattern = /<time[^>]*datetime="([^"]+)"/;

        const matches = content.match(commentPattern) || [];
        
        for (const match of matches.slice(0, 50)) {
          const userMatch = match.match(userPattern);
          const contentMatch = match.match(contentPattern);
          const timestampMatch = match.match(timestampPattern);

          if (contentMatch) {
            const textContent = contentMatch[1].replace(/<[^>]*>/g, '').trim();
            if (textContent.length > 10) {
              // Cost optimization: Using default language code to avoid OpenAI API costs
              const languageCode = 'en';
              
              comments.push({
                sessionId,
                sourceUrl: url,
                username: userMatch?.[1] || 'anonymous',
                content: textContent,
                datePosted: timestampMatch ? new Date(timestampMatch[1]) : undefined,
                languageCode,
                website: 'reddit',
                metadata: { extractedAt: new Date().toISOString() }
              });
            }
          }
        }
      }
    } catch (error) {
      console.error('Error extracting Reddit comments:', error);
    }

    return comments;
  }

  // Twitter extraction is now handled by the consolidated TwitterExtractor service

  private async extractYouTubeComments(html: string, url: string, sessionId: string): Promise<any[]> {
    const comments: any[] = [];
    
    // YouTube comments are typically loaded via JavaScript/API
    const commentPattern = /"contentText":\{"simpleText":"([^"]+)"/g;
    const userPattern = /"authorText":\{"simpleText":"([^"]+)"/g;

    let match;
    const contents = [];
    const users = [];

    while ((match = commentPattern.exec(html)) !== null) {
      contents.push(match[1]);
    }

    commentPattern.lastIndex = 0;
    while ((match = userPattern.exec(html)) !== null) {
      users.push(match[1]);
    }

    const minLength = Math.min(contents.length, users.length, 20);
    
    for (let i = 0; i < minLength; i++) {
      const content = contents[i]?.replace(/\\n/g, ' ').replace(/\\"/g, '"').trim();
      if (content && content.length > 10) {
        // Cost optimization: Using default language code to avoid OpenAI API costs
        const languageCode = 'en';
        
        comments.push({
          sessionId,
          sourceUrl: url,
          username: users[i] || 'anonymous',
          content,
          languageCode,
          website: 'youtube',
          metadata: { extractedAt: new Date().toISOString() }
        });
      }
    }

    return comments;
  }

  private async extractStackOverflowComments(html: string, url: string, sessionId: string): Promise<any[]> {
    const comments: any[] = [];
    
    // Check if this is a tag listing page or individual question page
    const isTagListingPage = url.includes('/questions/tagged/') || html.includes('questions-summary');
    
    if (isTagListingPage) {
      // Extract question URLs from tag listing page and add them to crawl queue
      const questionPattern = /<a[^>]*href="(\/questions\/\d+\/[^"]*)"[^>]*>/g;
      const questionUrls = new Set<string>();
      let match;
      
      while ((match = questionPattern.exec(html)) !== null && questionUrls.size < 10) {
        const questionPath = match[1];
        const fullUrl = `https://stackoverflow.com${questionPath}`;
        questionUrls.add(fullUrl);
      }
      
      // Add question URLs to crawl queue for this session
      for (const questionUrl of Array.from(questionUrls)) {
        await storage.addToCrawlQueue({
          sessionId,
          url: questionUrl,
          website: 'stackoverflow'
        });
      }
      
      console.log(`Added ${questionUrls.size} Stack Overflow question URLs to crawl queue from ${url}`);
      return []; // Return empty array as we're adding URLs to queue, not extracting comments yet
    }
    
    // Extract comments from individual question page
    const commentPattern = /<div[^>]*class="[^"]*comment[^"]*"[^>]*>[\s\S]*?<\/div>/g;
    const userPattern = /<a[^>]*href="\/users\/[^"]*"[^>]*>([^<]+)<\/a>/;
    const contentPattern = /<span[^>]*class="[^"]*comment-copy[^"]*"[^>]*>([\s\S]*?)<\/span>/;
    const scorePattern = /<span[^>]*class="[^"]*comment-score[^"]*"[^>]*>(\d+)<\/span>/;

    // Also extract question and answer content as comments
    const questionTitlePattern = /<h1[^>]*class="[^"]*fs-headline1[^"]*"[^>]*>([\s\S]*?)<\/h1>/;
    const questionBodyPattern = /<div[^>]*class="[^"]*s-prose[^"]*"[^>]*>([\s\S]*?)<\/div>/;
    const answerPattern = /<div[^>]*class="[^"]*answercell[^"]*"[^>]*>[\s\S]*?<\/div>/g;

    // Extract question title and body
    const titleMatch = html.match(questionTitlePattern);
    const bodyMatch = html.match(questionBodyPattern);
    
    if (titleMatch && bodyMatch) {
      const title = titleMatch[1].replace(/<[^>]*>/g, '').trim();
      const body = bodyMatch[1].replace(/<[^>]*>/g, '').trim();
      const content = `${title} ${body}`.slice(0, 500);
      
      if (content.length > 20) {
        // Cost optimization: Using default language code to avoid OpenAI API costs
        const languageCode = 'en';
        
        comments.push({
          sessionId,
          sourceUrl: url,
          username: 'question-author',
          content,
          languageCode,
          website: 'stackoverflow',
          metadata: { 
            extractedAt: new Date().toISOString(),
            type: 'question'
          }
        });
      }
    }

    // Extract actual comments
    const commentMatches = html.match(commentPattern) || [];
    
    for (const match of commentMatches.slice(0, 20)) {
      const userMatch = match.match(userPattern);
      const contentMatch = match.match(contentPattern);
      const scoreMatch = match.match(scorePattern);

      if (contentMatch) {
        const content = contentMatch[1].replace(/<[^>]*>/g, '').trim();
        if (content.length > 10) {
          // Cost optimization: Using default language code to avoid OpenAI API costs
          const languageCode = 'en';
          
          comments.push({
            sessionId,
            sourceUrl: url,
            username: userMatch?.[1] || 'anonymous',
            content,
            languageCode,
            website: 'stackoverflow',
            metadata: { 
              extractedAt: new Date().toISOString(),
              score: scoreMatch ? parseInt(scoreMatch[1]) : 0,
              type: 'comment'
            }
          });
        }
      }
    }

    return comments;
  }

  private async extractGenericComments(html: string, url: string, website: string, sessionId: string): Promise<any[]> {
    const comments: any[] = [];
    
    // Generic comment extraction for custom websites
    const patterns = [
      /<div[^>]*class="[^"]*comment[^"]*"[^>]*>([\s\S]*?)<\/div>/g,
      /<p[^>]*class="[^"]*comment[^"]*"[^>]*>([\s\S]*?)<\/p>/g,
      /<article[^>]*>([\s\S]*?)<\/article>/g,
    ];

    for (const pattern of patterns) {
      const matches = html.match(pattern) || [];
      
      for (const match of matches.slice(0, 20)) {
        const content = match.replace(/<[^>]*>/g, '').trim();
        if (content.length > 20) {
          // Cost optimization: Using default language code to avoid OpenAI API costs
          const languageCode = 'en';
          
          comments.push({
            sessionId,
            sourceUrl: url,
            content,
            languageCode,
            website: 'custom',
            metadata: { extractedAt: new Date().toISOString() }
          });
        }
      }

      if (comments.length > 0) break; // Found some comments, stop trying other patterns
    }

    return comments;
  }

  // Generate embeddings for all comments in a session that don't have embeddings
  private async generateEmbeddingsForSession(sessionId: string, onUpdate: (update: CrawlUpdate) => void): Promise<void> {
    console.log(`Generating embeddings for session ${sessionId}...`);
    
    try {
      // Get all comments for the session that don't have embeddings
      const commentsWithoutEmbeddings = await storage.getCommentsWithoutEmbeddings(sessionId);
      
      if (commentsWithoutEmbeddings.length === 0) {
        console.log('No comments need embedding generation');
        return;
      }
      
      console.log(`Generating embeddings for ${commentsWithoutEmbeddings.length} comments...`);
      
      // Generate embeddings in batches to avoid overwhelming the API
      const batchSize = 10;
      let processed = 0;
      
      for (let i = 0; i < commentsWithoutEmbeddings.length; i += batchSize) {
        const batch = commentsWithoutEmbeddings.slice(i, i + batchSize);
        
        // Process batch in parallel for efficiency
        const embeddingPromises = batch.map(async (comment) => {
          try {
            const embedding = await openaiService.createEmbedding(comment.content);
            await storage.updateCommentEmbedding(comment.id, embedding);
            processed++;
            
            // Send progress update every few items
            if (processed % 5 === 0 || processed === commentsWithoutEmbeddings.length) {
              onUpdate({
                type: 'progress',
                sessionId,
                data: { 
                  message: `Generated embeddings for ${processed}/${commentsWithoutEmbeddings.length} comments`,
                  embeddingProgress: { processed, total: commentsWithoutEmbeddings.length }
                }
              });
            }
          } catch (error) {
            console.error(`Failed to generate embedding for comment ${comment.id}:`, error);
            // Continue with other comments even if one fails
          }
        });
        
        await Promise.all(embeddingPromises);
        
        // Small delay between batches to be respectful to API limits
        if (i + batchSize < commentsWithoutEmbeddings.length) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      
      console.log(`Successfully generated embeddings for ${processed} comments`);
      
    } catch (error) {
      console.error('Error generating embeddings for session:', error);
      throw error;
    }
  }

  /**
   * Extract keywords from product name(s) using sophisticated text-based analysis
   * Supports comma-separated synonyms for comprehensive coverage
   * This replaces the OpenAI extractKeywords call to eliminate LLM costs
   */
  private extractKeywordsFromProduct(product: string): string[] {
    // Simple comma-separated keyword extraction
    const keywords = product.split(',').map(keyword => keyword.trim()).filter(keyword => keyword.length > 0);
    
    console.log(`🎯 Extracted ${keywords.length} keywords for "${product}":`, keywords.join(', '));
    
    return keywords;
  }

  /**
   * Reset the Stack Overflow circuit breaker
   * Used when manually resetting cooldowns to ensure the circuit breaker state is also reset
   */
  public resetStackOverflowCircuitBreaker(): void {
    try {
      console.log('[CrawlerService] Resetting StackOverflow circuit breaker');
      this.stackoverflowExtractor.resetCircuitBreaker();
    } catch (error) {
      console.error('[CrawlerService] Error resetting StackOverflow circuit breaker:', error);
      throw error;
    }
  }
}

export const crawlerService = new CrawlerService();
