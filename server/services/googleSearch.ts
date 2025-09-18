import { retryManager } from './retry-manager';
import { google } from 'googleapis';
import { JWT } from 'google-auth-library';

interface GoogleSearchResult {
  title: string;
  link: string;
  snippet: string;
  formattedUrl: string;
  displayLink: string;
}

interface GoogleSearchResponse {
  items?: GoogleSearchResult[];
  queries?: {
    request?: Array<{
      totalResults: string;
      searchTerms: string;
      count: number;
      startIndex: number;
    }>;
    nextPage?: Array<{
      totalResults: string;
      searchTerms: string;
      count: number;
      startIndex: number;
    }>;
  };
  searchInformation?: {
    searchTime: number;
    formattedSearchTime: string;
    totalResults: string;
    formattedTotalResults: string;
  };
  error?: {
    code: number;
    message: string;
    errors: Array<{
      domain: string;
      reason: string;
      message: string;
    }>;
  };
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
        throw new Error('Circuit breaker is open - Google CSE temporarily unavailable');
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

export class GoogleSearchService {
  private readonly serviceAccount: any | undefined;
  private readonly cxId: string | undefined;
  private readonly authClient: JWT | undefined;
  private readonly customSearch: any;
  
  private circuitBreaker = new CircuitBreaker({
    failureThreshold: 5,
    recoveryTimeout: 300000, // 5 minutes
    monitoringPeriod: 600000 // 10 minutes
  });

  private readonly REQUEST_TIMEOUT = 30000; // 30 seconds
  private readonly MAX_RESULTS_PER_REQUEST = 10; // Google CSE limit
  private readonly ABSOLUTE_MAX_RESULTS = 20; // Our internal limit

  constructor() {
    this.cxId = process.env.GOOGLE_CSE_CX;
    
    // Parse service account credentials from JSON
    try {
      if (process.env.GOOGLE_CSE_KEY) {
        this.serviceAccount = JSON.parse(process.env.GOOGLE_CSE_KEY);
        
        // Create JWT auth client for service account
        this.authClient = new JWT({
          email: this.serviceAccount.client_email,
          key: this.serviceAccount.private_key,
          scopes: ['https://www.googleapis.com/auth/cse']
        });
        
        // Initialize Custom Search API client
        this.customSearch = google.customsearch({ version: 'v1', auth: this.authClient });
      }
    } catch (error) {
      console.error('[Google Search] Failed to parse service account credentials:', error instanceof Error ? error.message : String(error));
    }

    if (!this.serviceAccount || !this.cxId) {
      console.warn('[Google Search] Missing required environment variables GOOGLE_CSE_KEY (service account JSON) or GOOGLE_CSE_CX');
    }
  }

  /**
   * Search for pages on a specific domain using Google Custom Search
   * @param domain - The domain to search within (e.g., "example.com")
   * @param keywords - Search keywords
   * @param maxResults - Maximum number of results to return (defaults to 10, max 20)
   * @returns Array of unique URLs found on the domain
   */
  async searchSite(domain: string, keywords: string, maxResults: number = 10): Promise<string[]> {
    if (!this.customSearch || !this.cxId) {
      console.error('[Google Search] Service account credentials not configured');
      return [];
    }

    // Validate and sanitize inputs
    const sanitizedDomain = this.sanitizeDomain(domain);
    const sanitizedKeywords = this.sanitizeKeywords(keywords);
    const clampedMaxResults = Math.min(Math.max(1, maxResults), this.ABSOLUTE_MAX_RESULTS);

    if (!sanitizedDomain || !sanitizedKeywords) {
      console.error('[Google Search] Invalid input parameters:', { domain, keywords });
      return [];
    }

    console.log(`[Google Search] Searching for "${sanitizedKeywords}" on site:${sanitizedDomain} (max: ${clampedMaxResults})`);

    try {
      return await this.circuitBreaker.execute(async () => {
        // Simple rate limiting without database tracking
        // Google CSE has its own quota limits, so we'll handle this in-memory
        const cooldownKey = 'google_cse_cooldown_until';
        const cooldownUntil = (global as any)[cooldownKey] || 0;
        
        if (Date.now() < cooldownUntil) {
          const remainingMs = cooldownUntil - Date.now();
          console.warn(`[Google Search] In cooldown for ${Math.round(remainingMs / 1000)}s`);
          return [];
        }
        
        const lastRequestKey = 'google_cse_last_request';
        const lastRequest = (global as any)[lastRequestKey] || 0;
        const timeSinceLastRequest = Date.now() - lastRequest;
        const minInterval = 2000; // 2 seconds between requests
        
        if (timeSinceLastRequest < minInterval) {
          const waitTime = minInterval - timeSinceLastRequest;
          console.warn(`[Google Search] Rate limiting: waiting ${waitTime}ms`);
          await new Promise(resolve => setTimeout(resolve, waitTime));
        }
        
        (global as any)[lastRequestKey] = Date.now();

        const searchResults: GoogleSearchResult[] = [];
        let startIndex = 1;
        let totalResultsNeeded = clampedMaxResults;

        // Google CSE allows max 100 results total, but we'll cap at our limit
        while (totalResultsNeeded > 0 && startIndex <= 91) { // 91 = 100 - 10 + 1
          const resultsThisBatch = Math.min(totalResultsNeeded, this.MAX_RESULTS_PER_REQUEST);
          
          try {
            const batchResults = await this.performSearch(
              sanitizedDomain,
              sanitizedKeywords,
              startIndex,
              resultsThisBatch
            );

            if (batchResults.length === 0) {
              console.log(`[Google Search] No more results found at startIndex ${startIndex}`);
              break;
            }

            searchResults.push(...batchResults);
            totalResultsNeeded -= batchResults.length;
            startIndex += this.MAX_RESULTS_PER_REQUEST;

            // Add delay between batch requests to respect rate limits
            if (totalResultsNeeded > 0 && startIndex <= 91) {
              await this.sleep(1000); // 1 second between batches
            }

          } catch (batchError) {
            console.warn(`[Google Search] Batch failed at startIndex ${startIndex}:`, batchError instanceof Error ? batchError.message : String(batchError));
            
            // If it's a rate limit error, stop trying more batches
            if (this.isRateLimitError(batchError)) {
              break;
            }
            
            // For other errors, continue with what we have
            break;
          }
        }

        // Convert results to URLs and deduplicate
        const urls = this.extractAndDeduplicateUrls(searchResults);
        
        console.log(`[Google Search] Found ${searchResults.length} results, returning ${urls.length} unique URLs`);
        return urls;
      });

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[Google Search] Search failed:', errorMessage);
      
      // Handle different error types without database tracking
      if (this.isRateLimitError(error)) {
        console.warn('[Google Search] Rate limit hit - Google CSE quota may be exceeded');
        // Set a longer cooldown in memory
        const cooldownKey = 'google_cse_cooldown_until';
        (global as any)[cooldownKey] = Date.now() + 300000; // 5 minute cooldown
      } else if (this.isPermanentError(error)) {
        console.error('[Google Search] Permanent error - check service account configuration');
      }

      return [];
    }
  }

  /**
   * Perform a single search request to Google Custom Search API
   */
  private async performSearch(
    domain: string,
    keywords: string,
    startIndex: number,
    numResults: number
  ): Promise<GoogleSearchResult[]> {
    const query = `${keywords} site:${domain}`;
    
    console.log(`[Google Search] API Request: ${query} (start: ${startIndex}, num: ${numResults})`);
    
    try {
      const response = await this.customSearch.cse.list({
        cx: this.cxId!,
        q: query,
        start: startIndex,
        num: numResults,
        safe: 'off',
        fields: 'items(title,link,snippet,formattedUrl,displayLink),queries,searchInformation'
      });

      // Return the search results
      const results = response.data.items || [];
      console.log(`[Google Search] API returned ${results.length} results`);
      
      return results;

    } catch (error) {
      // Handle Google API errors
      if (error instanceof Error) {
        const errorMessage = error.message;
        console.error(`[Google Search] API error: ${errorMessage}`);
        
        // Re-throw with a more descriptive message
        throw new Error(`Google CSE API error: ${errorMessage}`);
      }
      
      throw error;
    }
  }

  /**
   * Extract URLs from search results and deduplicate
   */
  private extractAndDeduplicateUrls(results: GoogleSearchResult[]): string[] {
    const seenPaths = new Set<string>();
    const uniqueUrls: string[] = [];

    for (const result of results) {
      const url = result.link;
      
      // Validate URL format
      if (!this.isValidUrl(url)) {
        console.debug(`[Google Search] Skipping invalid URL: ${url}`);
        continue;
      }

      try {
        const parsedUrl = new URL(url);
        const pathKey = `${parsedUrl.pathname}${parsedUrl.search}`;
        
        // Deduplicate by path (ignore fragments and minor variations)
        if (seenPaths.has(pathKey)) {
          console.debug(`[Google Search] Skipping duplicate path: ${pathKey}`);
          continue;
        }

        seenPaths.add(pathKey);
        uniqueUrls.push(url);
        
      } catch (urlError) {
        console.debug(`[Google Search] Failed to parse URL ${url}:`, urlError);
        continue;
      }
    }

    return uniqueUrls;
  }

  /**
   * Validate URL format - ensure it's HTTP/HTTPS
   */
  private isValidUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * Sanitize domain input to prevent injection
   */
  private sanitizeDomain(domain: string): string | null {
    if (typeof domain !== 'string' || !domain.trim()) {
      return null;
    }

    // Remove protocol, www prefix, and trailing slashes
    let sanitized = domain.trim()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/+$/, '');

    // Basic domain validation
    const domainRegex = /^[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9]*\.?[a-zA-Z]{2,}$/;
    if (!domainRegex.test(sanitized)) {
      return null;
    }

    return sanitized;
  }

  /**
   * Sanitize keywords to prevent injection
   */
  private sanitizeKeywords(keywords: string): string | null {
    if (typeof keywords !== 'string' || !keywords.trim()) {
      return null;
    }

    // Remove dangerous characters and limit length
    const sanitized = keywords
      .trim()
      .replace(/[<>\"'&]/g, '') // Remove HTML/script characters
      .substring(0, 200); // Limit length

    return sanitized.length > 0 ? sanitized : null;
  }

  /**
   * Check if error is related to rate limiting
   */
  private isRateLimitError(error: any): boolean {
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    
    return message.includes('quota') ||
           message.includes('rate limit') ||
           message.includes('too many requests') ||
           message.includes('429') ||
           message.includes('daily limit') ||
           message.includes('user rate limit') ||
           message.includes('rateLimitExceeded');
  }

  /**
   * Check if error is permanent (configuration/auth issues)
   */
  private isPermanentError(error: any): boolean {
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    
    return message.includes('invalid api key') ||
           message.includes('unauthorized') ||
           message.includes('forbidden') ||
           message.includes('invalid credentials') ||
           message.includes('access denied') ||
           message.includes('401') ||
           message.includes('403');
  }

  /**
   * Sleep utility for delays
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Get service status and configuration
   */
  getStatus(): {
    configured: boolean;
    circuitBreakerState: string;
    hasServiceAccount: boolean;
    hasCxId: boolean;
  } {
    return {
      configured: !!(this.customSearch && this.cxId),
      circuitBreakerState: this.circuitBreaker.getState(),
      hasServiceAccount: !!this.serviceAccount,
      hasCxId: !!this.cxId
    };
  }
}

// Export singleton instance  
export const googleSearchService = new GoogleSearchService();

// Also export the class for testing purposes
export default GoogleSearchService;