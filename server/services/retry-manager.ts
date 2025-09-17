import { storage } from "../storage";

export interface RetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
  maxRetries: number;
  jitterFactor: number;
  quotaLimits?: {
    requestsPerMinute?: number;
    requestsPerHour?: number;
    requestsPerDay?: number;
  };
}

export interface RetryResult {
  shouldRetry: boolean;
  nextRetryAt?: Date;
  errorType: 'rate_limit' | 'permanent' | 'transient';
  cooldownMs?: number;
  quotaExceeded?: boolean;
  recommendedDelayMs?: number;
}

export interface QuotaUsage {
  website: string;
  requestsThisMinute: number;
  requestsThisHour: number;
  requestsThisDay: number;
  lastRequestTime: Date;
  windowStart: {
    minute: Date;
    hour: Date;
    day: Date;
  };
}

export class RetryManager {
  private defaultConfig: RetryConfig = {
    baseDelayMs: 5000, // 5 seconds
    maxDelayMs: 300000, // 5 minutes
    maxRetries: 5,
    jitterFactor: 0.1
  };

  // In-memory quota tracking per website
  private quotaUsage: Map<string, QuotaUsage> = new Map();

  private websiteConfigs: Record<string, RetryConfig> = {
    reddit: {
      baseDelayMs: 10000, // 10 seconds for Reddit
      maxDelayMs: 600000, // 10 minutes
      maxRetries: 3,
      jitterFactor: 0.2,
      quotaLimits: {
        requestsPerMinute: 60,
        requestsPerHour: 1000
      }
    },
    twitter: {
      baseDelayMs: 15000, // 15 seconds for Twitter
      maxDelayMs: 900000, // 15 minutes
      maxRetries: 3,
      jitterFactor: 0.15,
      quotaLimits: {
        requestsPerMinute: 300, // X API v2 standard
        requestsPerHour: 10000
      }
    },
    youtube: {
      baseDelayMs: 8000, // 8 seconds for YouTube
      maxDelayMs: 480000, // 8 minutes
      maxRetries: 4,
      jitterFactor: 0.1,
      quotaLimits: {
        requestsPerMinute: 100,
        requestsPerHour: 10000,
        requestsPerDay: 50000
      }
    },
    stackoverflow: {
      baseDelayMs: 6000, // 6 seconds for Stack Overflow
      maxDelayMs: 360000, // 6 minutes
      maxRetries: 4,
      jitterFactor: 0.1,
      quotaLimits: {
        requestsPerMinute: 30,
        requestsPerHour: 300,
        requestsPerDay: 10000
      }
    },
    google_cse: {
      baseDelayMs: 12000, // 12 seconds for Google CSE
      maxDelayMs: 720000, // 12 minutes
      maxRetries: 3,
      jitterFactor: 0.2,
      quotaLimits: {
        requestsPerMinute: 10, // Conservative limit for Google CSE
        requestsPerDay: 100    // Daily quota limit
      }
    }
  };

  /**
   * Classify error type based on HTTP status and error message
   */
  classifyError(error: Error, statusCode?: number, website?: string): 'rate_limit' | 'permanent' | 'transient' {
    const message = error.message.toLowerCase();

    // Website-specific rate limit patterns
    const websiteSpecificRateLimit = this.isWebsiteSpecificRateLimit(message, website);
    if (websiteSpecificRateLimit) {
      return 'rate_limit';
    }

    // General rate limiting indicators
    if (statusCode === 429 || 
        statusCode === 503 || 
        message.includes('rate limit') || 
        message.includes('too many requests') ||
        message.includes('quota exceeded') ||
        message.includes('api limit') ||
        message.includes('throttled') ||
        message.includes('rate limited') ||
        message.includes('exceeded') ||
        message.includes('quota') ||
        message.includes('daily limit')) {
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
        message.includes('access denied') ||
        message.includes('invalid credentials') ||
        message.includes('authentication') && !message.includes('timeout')) {
      return 'permanent';
    }

    // Transient errors (network issues, temporary server problems)
    if (statusCode === 500 || 
        statusCode === 502 || 
        statusCode === 504 ||
        statusCode === 503 && !message.includes('rate') ||
        message.includes('network') ||
        message.includes('timeout') ||
        message.includes('connection') ||
        message.includes('temporary') ||
        message.includes('server error') ||
        message.includes('bad gateway') ||
        message.includes('service unavailable')) {
      return 'transient';
    }

    // Default to transient for unknown errors
    return 'transient';
  }

  /**
   * Check for website-specific rate limit patterns
   */
  private isWebsiteSpecificRateLimit(message: string, website?: string): boolean {
    if (!website) return false;
    
    switch (website) {
      case 'reddit':
        return message.includes('oauth') && message.includes('429') ||
               message.includes('reddit') && message.includes('limit') ||
               message.includes('requests per minute');
      
      case 'twitter':
        return message.includes('rate limit exceeded') ||
               message.includes('twitter api') && message.includes('limit') ||
               message.includes('x-rate-limit') ||
               message.includes('too many requests');
      
      case 'youtube':
        return message.includes('youtube data api') && message.includes('quota') ||
               message.includes('quotaexceeded') ||
               message.includes('usage limits');
      
      case 'stackoverflow':
        return message.includes('api quota') ||
               message.includes('throttle') ||
               message.includes('backoff');
      
      case 'google_cse':
        return message.includes('quota') ||
               message.includes('rateLimitExceeded') ||
               message.includes('daily limit') ||
               message.includes('user rate limit') ||
               message.includes('google cse') && message.includes('limit');
      
      default:
        return false;
    }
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

  /**
   * Track a request for quota management
   */
  async trackRequest(website: string): Promise<boolean> {
    const config = this.getConfigForWebsite(website);
    if (!config.quotaLimits) return true; // No quota limits configured

    const now = new Date();
    let usage = this.quotaUsage.get(website);

    if (!usage) {
      usage = {
        website,
        requestsThisMinute: 0,
        requestsThisHour: 0,
        requestsThisDay: 0,
        lastRequestTime: now,
        windowStart: {
          minute: now,
          hour: now,
          day: now
        }
      };
      this.quotaUsage.set(website, usage);
    }

    // Reset counters if windows have expired
    this.resetExpiredWindows(usage, now);

    // Check if any quota would be exceeded
    const wouldExceedQuota = this.wouldExceedQuota(usage, config.quotaLimits);
    if (wouldExceedQuota) {
      console.log(`[RetryManager] Request blocked for ${website} - quota would be exceeded`);
      return false;
    }

    // Increment counters
    usage.requestsThisMinute++;
    usage.requestsThisHour++;
    usage.requestsThisDay++;
    usage.lastRequestTime = now;

    return true;
  }

  /**
   * Check if a request would exceed quota limits
   */
  private wouldExceedQuota(usage: QuotaUsage, limits: NonNullable<RetryConfig['quotaLimits']>): boolean {
    if (limits.requestsPerMinute && usage.requestsThisMinute >= limits.requestsPerMinute) {
      return true;
    }
    if (limits.requestsPerHour && usage.requestsThisHour >= limits.requestsPerHour) {
      return true;
    }
    if (limits.requestsPerDay && usage.requestsThisDay >= limits.requestsPerDay) {
      return true;
    }
    return false;
  }

  /**
   * Reset expired quota windows
   */
  private resetExpiredWindows(usage: QuotaUsage, now: Date): void {
    // Reset minute window
    if (now.getTime() - usage.windowStart.minute.getTime() >= 60000) {
      usage.requestsThisMinute = 0;
      usage.windowStart.minute = now;
    }

    // Reset hour window
    if (now.getTime() - usage.windowStart.hour.getTime() >= 3600000) {
      usage.requestsThisHour = 0;
      usage.windowStart.hour = now;
    }

    // Reset day window
    if (now.getTime() - usage.windowStart.day.getTime() >= 86400000) {
      usage.requestsThisDay = 0;
      usage.windowStart.day = now;
    }
  }

  /**
   * Get current quota usage for a website
   */
  getQuotaUsage(website: string): QuotaUsage | null {
    const usage = this.quotaUsage.get(website);
    if (!usage) return null;

    // Update expired windows before returning
    this.resetExpiredWindows(usage, new Date());
    return { ...usage }; // Return a copy
  }

  /**
   * Calculate recommended delay based on quota limits
   */
  calculateQuotaDelay(website: string): number {
    const config = this.getConfigForWebsite(website);
    const usage = this.quotaUsage.get(website);
    
    if (!config.quotaLimits || !usage) return 0;

    const now = new Date();
    let maxDelayMs = 0;

    // Check minute limit
    if (config.quotaLimits.requestsPerMinute && usage.requestsThisMinute >= config.quotaLimits.requestsPerMinute) {
      const timeUntilMinuteReset = 60000 - (now.getTime() - usage.windowStart.minute.getTime());
      maxDelayMs = Math.max(maxDelayMs, Math.max(0, timeUntilMinuteReset));
    }

    // Check hour limit
    if (config.quotaLimits.requestsPerHour && usage.requestsThisHour >= config.quotaLimits.requestsPerHour) {
      const timeUntilHourReset = 3600000 - (now.getTime() - usage.windowStart.hour.getTime());
      maxDelayMs = Math.max(maxDelayMs, Math.max(0, timeUntilHourReset));
    }

    // Check day limit
    if (config.quotaLimits.requestsPerDay && usage.requestsThisDay >= config.quotaLimits.requestsPerDay) {
      const timeUntilDayReset = 86400000 - (now.getTime() - usage.windowStart.day.getTime());
      maxDelayMs = Math.max(maxDelayMs, Math.max(0, timeUntilDayReset));
    }

    return maxDelayMs;
  }

  /**
   * Enhanced shouldRetry with quota awareness
   */
  async shouldRetryWithQuota(
    sessionId: string,
    website: string,
    error: Error,
    currentRetryCount: number,
    statusCode?: number
  ): Promise<RetryResult> {
    const config = this.getConfigForWebsite(website);
    const errorType = this.classifyError(error, statusCode, website);

    // Never retry permanent failures
    if (errorType === 'permanent') {
      return {
        shouldRetry: false,
        errorType,
        quotaExceeded: false
      };
    }

    // Check if we've exceeded max retries
    if (currentRetryCount >= config.maxRetries) {
      return {
        shouldRetry: false,
        errorType,
        quotaExceeded: false
      };
    }

    // Check quota limits
    const quotaDelay = this.calculateQuotaDelay(website);
    let nextRetryDelayMs: number;
    
    if (errorType === 'rate_limit') {
      // For rate limits, use longer delays and consider quota
      nextRetryDelayMs = Math.max(
        this.calculateBackoff(currentRetryCount + 1, config),
        quotaDelay
      );
      
      // Set website-wide cooldown for rate limits
      const cooldownMs = Math.max(nextRetryDelayMs * 2, quotaDelay); // Cooldown is longer than retry delay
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
        cooldownMs,
        quotaExceeded: quotaDelay > 0,
        recommendedDelayMs: nextRetryDelayMs
      };
    } else {
      // For transient errors, use standard backoff but consider quota
      nextRetryDelayMs = Math.max(
        this.calculateBackoff(currentRetryCount, config),
        quotaDelay
      );
      
      return {
        shouldRetry: true,
        nextRetryAt: new Date(Date.now() + nextRetryDelayMs),
        errorType,
        quotaExceeded: quotaDelay > 0,
        recommendedDelayMs: nextRetryDelayMs
      };
    }
  }
}

export const retryManager = new RetryManager();