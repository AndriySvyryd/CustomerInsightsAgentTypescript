import { storage } from "../storage";

export interface RetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetries: number;
  jitterFactor: number;
}

export interface RetryResult {
  shouldRetry: boolean;
  nextRetryAt?: Date;
  errorType: 'rate_limit' | 'permanent' | 'transient';
  cooldownMs?: number;
}

export class RetryManager {
  private defaultConfig: RetryConfig = {
    baseDelayMs: 5000, // 5 seconds
    maxDelayMs: 300000, // 5 minutes
    maxRetries: 5,
    jitterFactor: 0.1
  };

  private websiteConfigs: Record<string, RetryConfig> = {
    reddit: {
      baseDelayMs: 10000, // 10 seconds for Reddit
      maxDelayMs: 600000, // 10 minutes
      maxRetries: 3,
      jitterFactor: 0.2
    },
    twitter: {
      baseDelayMs: 15000, // 15 seconds for Twitter
      maxDelayMs: 900000, // 15 minutes
      maxRetries: 3,
      jitterFactor: 0.15
    },
    youtube: {
      baseDelayMs: 8000, // 8 seconds for YouTube
      maxDelayMs: 480000, // 8 minutes
      maxRetries: 4,
      jitterFactor: 0.1
    },
    stackoverflow: {
      baseDelayMs: 6000, // 6 seconds for Stack Overflow
      maxDelayMs: 360000, // 6 minutes
      maxRetries: 4,
      jitterFactor: 0.1
    }
  };

  /**
   * Classify error type based on HTTP status and error message
   */
  classifyError(error: Error, statusCode?: number): 'rate_limit' | 'permanent' | 'transient' {
    const message = error.message.toLowerCase();

    // Rate limiting indicators
    if (statusCode === 429 || 
        statusCode === 503 || 
        message.includes('rate limit') || 
        message.includes('too many requests') ||
        message.includes('quota exceeded') ||
        message.includes('api limit') ||
        message.includes('throttled')) {
      return 'rate_limit';
    }

    // Permanent failures (don't retry)
    if (statusCode === 401 || 
        statusCode === 403 || 
        statusCode === 404 || 
        statusCode === 410 ||
        message.includes('unauthorized') ||
        message.includes('forbidden') ||
        message.includes('not found') ||
        message.includes('access denied')) {
      return 'permanent';
    }

    // Transient errors (network issues, temporary server problems)
    if (statusCode === 500 || 
        statusCode === 502 || 
        statusCode === 504 ||
        message.includes('network') ||
        message.includes('timeout') ||
        message.includes('connection') ||
        message.includes('temporary')) {
      return 'transient';
    }

    // Default to transient for unknown errors
    return 'transient';
  }

  /**
   * Calculate exponential backoff with jitter
   */
  calculateBackoff(retryCount: number, config: RetryConfig): number {
    const exponentialDelay = config.baseDelayMs * Math.pow(2, retryCount);
    const cappedDelay = Math.min(exponentialDelay, config.maxDelayMs);
    
    // Add jitter to prevent thundering herd
    const jitter = cappedDelay * config.jitterFactor * Math.random();
    const finalDelay = cappedDelay + jitter;
    
    return Math.floor(finalDelay);
  }

  /**
   * Get retry configuration for a specific website
   */
  getConfigForWebsite(website: string): RetryConfig {
    return this.websiteConfigs[website] || this.defaultConfig;
  }

  /**
   * Determine if and when to retry a failed crawl item
   */
  async shouldRetry(
    sessionId: string,
    website: string,
    error: Error,
    currentRetryCount: number,
    statusCode?: number
  ): Promise<RetryResult> {
    const config = this.getConfigForWebsite(website);
    const errorType = this.classifyError(error, statusCode);

    // Never retry permanent failures
    if (errorType === 'permanent') {
      return {
        shouldRetry: false,
        errorType
      };
    }

    // Check if we've exceeded max retries
    if (currentRetryCount >= config.maxRetries) {
      return {
        shouldRetry: false,
        errorType
      };
    }

    // Calculate next retry time based on error type
    let nextRetryDelayMs: number;
    
    if (errorType === 'rate_limit') {
      // For rate limits, use longer delays and set website cooldown
      nextRetryDelayMs = this.calculateBackoff(currentRetryCount + 1, config);
      
      // Set website-wide cooldown for rate limits
      const cooldownMs = nextRetryDelayMs * 2; // Cooldown is longer than retry delay
      const cooldownUntil = new Date(Date.now() + cooldownMs);
      
      await storage.upsertCrawlCooldown(
        sessionId,
        website,
        'cooldown',
        cooldownUntil,
        errorType
      );

      return {
        shouldRetry: true,
        nextRetryAt: new Date(Date.now() + nextRetryDelayMs),
        errorType,
        cooldownMs
      };
    } else {
      // For transient errors, use standard backoff without website cooldown
      nextRetryDelayMs = this.calculateBackoff(currentRetryCount, config);
      
      return {
        shouldRetry: true,
        nextRetryAt: new Date(Date.now() + nextRetryDelayMs),
        errorType
      };
    }
  }

  /**
   * Handle failed crawl item by updating retry state
   */
  async handleFailedCrawl(
    crawlItemId: string,
    sessionId: string,
    website: string,
    error: Error,
    currentRetryCount: number,
    statusCode?: number
  ): Promise<void> {
    const retryResult = await this.shouldRetry(
      sessionId,
      website,
      error,
      currentRetryCount,
      statusCode
    );

    if (retryResult.shouldRetry && retryResult.nextRetryAt) {
      // Schedule for retry
      await storage.updateCrawlItemRetry(
        crawlItemId,
        retryResult.nextRetryAt,
        statusCode || 0,
        error.message,
        retryResult.errorType
      );
      
      console.log(`Scheduled retry for ${website} item ${crawlItemId} at ${retryResult.nextRetryAt.toISOString()}`);
    } else {
      // Mark as permanently failed
      await storage.markCrawlItemFailed(crawlItemId);
      
      console.log(`Marked ${website} item ${crawlItemId} as permanently failed: ${retryResult.errorType}`);
    }
  }

  /**
   * Check if a website is currently in cooldown
   */
  async isWebsiteInCooldown(sessionId: string, website: string): Promise<boolean> {
    const cooldown = await storage.getCrawlCooldown(sessionId, website);
    
    if (!cooldown || cooldown.state === 'idle') {
      return false;
    }

    if (cooldown.nextRetryAt && cooldown.nextRetryAt <= new Date()) {
      // Cooldown has expired, clear it
      await storage.clearCrawlCooldown(sessionId, website);
      return false;
    }

    return cooldown.state === 'cooldown' || cooldown.state === 'blocked';
  }

  /**
   * Get remaining cooldown time for a website
   */
  async getCooldownTimeRemaining(sessionId: string, website: string): Promise<number> {
    const cooldown = await storage.getCrawlCooldown(sessionId, website);
    
    if (!cooldown || cooldown.state === 'idle' || !cooldown.nextRetryAt) {
      return 0;
    }

    const remaining = cooldown.nextRetryAt.getTime() - Date.now();
    return Math.max(0, remaining);
  }

  /**
   * Get all cooldown statuses for a session
   */
  async getAllCooldownStatuses(sessionId: string): Promise<Array<{
    website: string;
    state: string;
    timeRemainingMs: number;
    nextRetryAt?: Date;
    lastErrorType?: string;
  }>> {
    const cooldowns = await storage.getAllCrawlCooldowns(sessionId);
    
    const results = [];
    for (const cooldown of cooldowns) {
      const timeRemainingMs = await this.getCooldownTimeRemaining(sessionId, cooldown.website);
      results.push({
        website: cooldown.website,
        state: cooldown.state,
        timeRemainingMs,
        nextRetryAt: cooldown.nextRetryAt || undefined,
        lastErrorType: cooldown.lastErrorType || undefined
      });
    }
    return results;
  }

  /**
   * Reset all cooldowns for a session (useful for manual retry)
   */
  async resetAllCooldowns(sessionId: string): Promise<void> {
    const cooldowns = await storage.getAllCrawlCooldowns(sessionId);
    
    for (const cooldown of cooldowns) {
      await storage.clearCrawlCooldown(sessionId, cooldown.website);
    }
    
    console.log(`Reset all cooldowns for session ${sessionId}`);
  }
}

export const retryManager = new RetryManager();