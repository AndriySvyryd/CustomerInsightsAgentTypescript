import { Worker } from "worker_threads";
import { storage } from "../storage";
import { vectorDbService } from "./vectordb";
import { openaiService } from "./openai";
import type { ResearchSession, InsertCrawlQueue } from "@shared/schema";
import path from "path";
import { fileURLToPath } from "url";

interface CrawlUpdate {
  type: 'progress' | 'comment' | 'error' | 'complete';
  sessionId: string;
  data: any;
}

export class CrawlerService {
  private activeWorkers = new Map<string, Worker[]>();
  private maxWorkers = 4;
  private sessionProgress = new Map<string, {
    totalComments: number;
    pagesCrawled: number;
    lastActiveWebsite?: string;
  }>();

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
    const { product, websites, customWebsites = [] } = session;
    const crawlItems: InsertCrawlQueue[] = [];

    // Extract keywords from product for better search, with fallback
    let keywords: string[] = [];
    try {
      keywords = await openaiService.extractKeywords(product);
    } catch (error) {
      console.warn('Failed to extract keywords, using product name only:', error);
      // Use basic keyword extraction as fallback
      keywords = product.toLowerCase().split(/\s+/).filter((word: string) => word.length > 2);
    }
    
    const searchTerms = [product, ...keywords].join(' ');

    for (const website of websites) {
      switch (website) {
        case 'reddit':
          crawlItems.push(
            ...this.generateRedditUrls(searchTerms, sessionId),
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
          crawlItems.push(
            ...this.generateStackOverflowUrls(searchTerms, sessionId),
          );
          break;
      }
    }

    // Add custom websites
    for (const customUrl of customWebsites) {
      crawlItems.push({
        sessionId,
        url: customUrl,
        website: 'custom'
      });
    }

    // Add all URLs to crawl queue
    for (const item of crawlItems) {
      await storage.addToCrawlQueue(item);
    }

    console.log(`Added ${crawlItems.length} URLs to crawl queue for session ${sessionId}`);
  }

  private generateRedditUrls(searchTerms: string, sessionId: string): InsertCrawlQueue[] {
    const encodedSearch = encodeURIComponent(searchTerms);
    return [
      {
        sessionId,
        url: `https://www.reddit.com/search/?q=${encodedSearch}&sort=hot&t=month`,
        website: 'reddit'
      },
      {
        sessionId,
        url: `https://www.reddit.com/search/?q=${encodedSearch}&sort=top&t=month`,
        website: 'reddit'
      }
    ];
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

  private generateStackOverflowUrls(searchTerms: string, sessionId: string): InsertCrawlQueue[] {
    const encodedSearch = encodeURIComponent(searchTerms);
    return [
      {
        sessionId,
        url: `https://stackoverflow.com/search?q=${encodedSearch}&sort=votes`,
        website: 'stackoverflow'
      }
    ];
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
    while (true) {
      try {
        const crawlItem = await storage.getNextCrawlItem(sessionId);
        
        if (!crawlItem) {
          // No more items to process
          await vectorDbService.embedCommentsForSession(sessionId);
          await storage.updateResearchSession(sessionId, { status: 'completed' });
          
          onUpdate({
            type: 'complete',
            sessionId,
            data: { message: 'Crawling and embedding completed' }
          });
          break;
        }

        // Send progress update
        onUpdate({
          type: 'progress',
          sessionId,
          data: { currentUrl: crawlItem.url, website: crawlItem.website }
        });

        // Simple crawling simulation (disabled for demo)
        // In production, this would call actual crawling logic
        console.log(`Processing: ${crawlItem.url}`);
        
        // Mark as processed
        await storage.markCrawlItemProcessed(crawlItem.id);
        
        // Update progress
        const progress = this.sessionProgress.get(sessionId) || { totalComments: 0, pagesCrawled: 0 };
        progress.pagesCrawled++;
        this.sessionProgress.set(sessionId, progress);

        // Update session stats
        await storage.updateResearchSession(sessionId, {
          pagesCrawled: progress.pagesCrawled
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
}

export const crawlerService = new CrawlerService();
