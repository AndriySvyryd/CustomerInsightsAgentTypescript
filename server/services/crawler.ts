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
      keywords = product.toLowerCase().split(/\s+/).filter(word => word.length > 2);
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
    const workerCount = Math.min(this.maxWorkers, 4);
    const workers: Worker[] = [];

    for (let i = 0; i < workerCount; i++) {
      // Get current directory for ES modules
      const __filename = fileURLToPath(import.meta.url);
      const __dirname = path.dirname(__filename);
      
      const worker = new Worker(path.join(__dirname, '../workers/crawlWorker.ts'), {
        execArgv: ['--loader', 'tsx/esm']
      });

      worker.postMessage({ sessionId });

      worker.on('message', (message) => {
        // Update session progress tracking
        const progress = this.sessionProgress.get(sessionId);
        if (progress) {
          if (message.type === 'comment') {
            progress.totalComments++;
          }
          if (message.type === 'progress' && message.data.completedUrl) {
            progress.pagesCrawled++;
          }
          if (message.data.website) {
            progress.lastActiveWebsite = message.data.website;
          }
        }

        // Enhance message with aggregated progress data
        const enhancedMessage = {
          ...message,
          data: {
            ...message.data,
            totalComments: progress?.totalComments || 0,
            pagesCrawled: progress?.pagesCrawled || 0,
          }
        };

        onUpdate(enhancedMessage);

        // If worker completed or errored, restart it if there are more items
        if (message.type === 'complete' || message.type === 'error') {
          this.checkAndRestartWorker(worker, sessionId, onUpdate);
        }

        // Handle embedding new comments
        if (message.type === 'comment') {
          vectorDbService.embedComment(message.data).catch(console.error);
        }
      });

      worker.on('error', (error) => {
        console.error('Worker error:', error);
        onUpdate({
          type: 'error',
          sessionId,
          data: { message: 'Worker encountered an error', error: error.message }
        });
      });

      workers.push(worker);
    }

    // Track all workers for this session
    this.activeWorkers.set(sessionId, workers);
  }

  private async checkAndRestartWorker(
    worker: Worker, 
    sessionId: string, 
    onUpdate: (update: CrawlUpdate) => void
  ): Promise<void> {
    // Check if there are more items to process
    const nextItem = await storage.getNextCrawlItem(sessionId);
    if (nextItem) {
      worker.postMessage({ sessionId });
    } else {
      // No more items, start embedding process for any unembedded comments
      await vectorDbService.embedCommentsForSession(sessionId);
      
      // Update session status to completed
      await storage.updateResearchSession(sessionId, { status: 'completed' });
      
      onUpdate({
        type: 'complete',
        sessionId,
        data: { message: 'Crawling and embedding completed' }
      });
    }
  }

  async stopCrawling(sessionId: string): Promise<void> {
    const workers = this.activeWorkers.get(sessionId);
    if (workers) {
      // Terminate all workers for this session
      await Promise.all(workers.map(worker => worker.terminate()));
      this.activeWorkers.delete(sessionId);
    }
    
    // Clean up progress tracking
    this.sessionProgress.delete(sessionId);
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
