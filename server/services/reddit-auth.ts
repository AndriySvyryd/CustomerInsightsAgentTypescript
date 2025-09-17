// Using built-in fetch API (Node.js 18+)
import { retryManager } from './retry-manager';

interface RedditToken {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

interface TokenInfo {
  token: string;
  expiresAt: number;
}

export class RedditAuthService {
  private clientId: string;
  private clientSecret: string;
  private username: string;
  private password: string;
  private currentToken: TokenInfo | null = null;
  private readonly USER_AGENT = 'CustomerInsightsBot:1.0.0 (by /u/replit-agent)';

  constructor() {
    this.clientId = process.env.REDDIT_CLIENT_ID!;
    this.clientSecret = process.env.REDDIT_CLIENT_SECRET!;
    this.username = process.env.REDDIT_USERNAME!;
    this.password = process.env.REDDIT_PASSWORD!;

    if (!this.clientId || !this.clientSecret || !this.username || !this.password) {
      throw new Error('Reddit credentials not found in environment variables');
    }
  }

  async getAccessToken(): Promise<string> {
    // Check if current token is still valid
    if (this.currentToken && Date.now() < this.currentToken.expiresAt) {
      return this.currentToken.token;
    }

    // Get new token
    await this.refreshToken();
    return this.currentToken!.token;
  }

  private async refreshToken(): Promise<void> {
    try {
      console.log('[Reddit Auth] Requesting new access token...');
      
      const auth = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
      
      const response = await fetch('https://www.reddit.com/api/v1/access_token', {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${auth}`,
          'User-Agent': this.USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'password',
          username: this.username,
          password: this.password,
          scope: 'read',
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        if (response.status === 401) {
          console.error('[Reddit Auth] 401 Unauthorized - Check Reddit app configuration and credentials');
          throw new Error(`Reddit authentication failed (401 Unauthorized). This may indicate: 1) Reddit app is not configured as "script" type (recreate at https://www.reddit.com/prefs/apps), 2) Invalid username/password, or 3) Incorrect client ID/secret. Error: ${errorText}`);
        }
        throw new Error(`Reddit auth failed: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const tokenData = await response.json() as RedditToken;
      
      if (!tokenData.access_token) {
        console.error('[Reddit Auth] Authentication failed - likely app configuration issue');
        if (tokenData.error === 'unauthorized_client' && tokenData.error_description?.includes('script apps')) {
          throw new Error('Reddit app must be created as "script" type for password authentication. Please recreate your Reddit app at https://www.reddit.com/prefs/apps and choose "script" as the app type.');
        }
        throw new Error(`Reddit authentication failed: ${tokenData.error} - ${tokenData.error_description}`);
      }

      // Store token with expiry (subtract 5 minutes for safety)
      const expiresAt = Date.now() + (tokenData.expires_in! * 1000) - (5 * 60 * 1000);
      this.currentToken = {
        token: tokenData.access_token,
        expiresAt,
      };

      console.log('[Reddit Auth] Successfully obtained access token');
    } catch (error) {
      console.error('[Reddit Auth] Failed to get access token:', error);
      throw error;
    }
  }

  async makeAuthenticatedRequest(url: string): Promise<Response> {
    // Check quota before making request
    const canMakeRequest = await retryManager.trackRequest('reddit');
    if (!canMakeRequest) {
      const quotaDelay = retryManager.calculateQuotaDelay('reddit');
      console.warn(`[Reddit Auth] Quota exceeded, delaying request by ${quotaDelay}ms`);
      throw new Error(`Reddit API quota exceeded. Please wait ${Math.round(quotaDelay / 1000)} seconds before retrying.`);
    }

    const token = await this.getAccessToken();
    
    // Convert reddit.com URLs to oauth.reddit.com
    const oauthUrl = url.replace('https://old.reddit.com', 'https://oauth.reddit.com')
                       .replace('https://www.reddit.com', 'https://oauth.reddit.com');
    
    const response = await fetch(oauthUrl, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'User-Agent': this.USER_AGENT,
      },
    });

    // Enhanced rate limiting handling
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after');
      const waitTime = retryAfter ? parseInt(retryAfter) * 1000 : 60000; // Default to 1 minute
      
      console.warn(`[Reddit Auth] Rate limited (429), server suggested waiting ${waitTime}ms`);
      throw new Error(`Reddit API rate limit exceeded (429). Retry after ${Math.round(waitTime / 1000)} seconds.`);
    }

    return response;
  }

  getUserAgent(): string {
    return this.USER_AGENT;
  }
}

// Singleton instance
export const redditAuth = new RedditAuthService();