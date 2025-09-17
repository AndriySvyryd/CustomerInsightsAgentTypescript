import { parentPort } from 'worker_threads';
import { storage } from '../storage';
import { getTwitterExtractor } from '../services/twitter-extractor';
import { getYoutubeExtractor } from '../services/youtube-extractor';
import type { InsertComment } from '@shared/schema';

// Cost-optimized heuristic language detection function
function detectLanguageHeuristic(content: string): string {
  // Simple heuristic-based language detection to save costs
  const text = content.toLowerCase();
  
  // English indicators
  if (/\b(the|and|is|are|was|were|have|has|will|would|could|should|this|that|function|method|class|variable)\b/.test(text)) {
    return 'en';
  }
  
  // Spanish indicators
  if (/\b(el|la|es|son|y|de|en|un|una|que|con|por|como|pero|función|método|clase|variable)\b/.test(text)) {
    return 'es';
  }
  
  // French indicators
  if (/\b(le|la|les|est|sont|et|de|dans|un|une|que|avec|pour|comme|mais|fonction|méthode|classe|variable)\b/.test(text)) {
    return 'fr';
  }
  
  // German indicators
  if (/\b(der|die|das|ist|sind|und|von|in|ein|eine|dass|mit|für|wie|aber|funktion|methode|klasse|variable)\b/.test(text)) {
    return 'de';
  }
  
  // Portuguese indicators  
  if (/\b(o|a|os|as|é|são|e|de|em|um|uma|que|com|para|como|mas|função|método|classe|variável)\b/.test(text)) {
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
  
  // Default to English for web content
  return 'en';
}

// Simple web scraping implementation
// Note: In production, you would use proper APIs where available
async function crawlUrl(url: string, website: string, sessionId: string): Promise<InsertComment[]> {
  try {
    console.log(`[Crawler] Starting crawl for ${website}: ${url}`);
    
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CustomerInsightsBot/1.0)',
        ...(website === 'reddit' && { 'Accept': 'application/json' })
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    console.log(`[Crawler] Content-Type for ${website}: ${contentType}`);
    
    let content: string;
    let isJson = false;
    
    // Handle Reddit specifically - ensure we get JSON
    if (website === 'reddit') {
      if (contentType.includes('application/json')) {
        content = await response.text();
        isJson = true;
        console.log('[Reddit Extractor] Received JSON response');
      } else {
        // Transform URL to JSON API endpoint and retry
        let jsonUrl = url;
        if (!url.endsWith('.json')) {
          jsonUrl = url.endsWith('/') ? `${url.slice(0, -1)}.json` : `${url}.json`;
        }
        
        console.log(`[Reddit Extractor] Received HTML, retrying with JSON API: ${jsonUrl}`);
        
        const jsonResponse = await fetch(jsonUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; CustomerInsightsBot/1.0)',
            'Accept': 'application/json'
          },
        });
        
        if (!jsonResponse.ok) {
          throw new Error(`JSON API request failed: HTTP ${jsonResponse.status}`);
        }
        
        const jsonContentType = jsonResponse.headers.get('content-type') || '';
        console.log(`[Reddit Extractor] JSON API Content-Type: ${jsonContentType}`);
        
        content = await jsonResponse.text();
        isJson = true;
      }
    } else {
      content = await response.text();
    }

    const comments: InsertComment[] = [];

    // Basic comment extraction based on website
    switch (website) {
      case 'reddit':
        if (isJson) {
          comments.push(...await extractRedditComments(content, url));
        } else {
          console.error('[Reddit Extractor] Failed to get JSON content for Reddit URL');
        }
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
        comments.push(...await extractStackOverflowComments(content, url));
        break;
      default:
        comments.push(...await extractGenericComments(content, url, website));
        break;
    }

    return comments;
  } catch (error) {
    console.error(`Error crawling ${url}:`, error);
    return [];
  }
}

async function extractRedditComments(jsonData: string, url: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  try {
    console.log('[Reddit Extractor] Processing JSON data from Reddit API');
    console.log(`[Reddit Extractor] Data length: ${jsonData.length} characters`);
    
    // Additional validation for JSON content
    if (!jsonData || jsonData.trim().length === 0) {
      console.error('[Reddit Extractor] Empty JSON data received');
      return comments;
    }
    
    // Check if content looks like HTML instead of JSON
    if (jsonData.trim().startsWith('<!DOCTYPE') || jsonData.trim().startsWith('<html')) {
      console.error('[Reddit Extractor] Received HTML content instead of JSON');
      return comments;
    }
    
    const redditData = JSON.parse(jsonData);
    console.log('[Reddit Extractor] Successfully parsed JSON data');
    
    // Handle Reddit JSON structure - posts are in data.children
    if (!redditData.data || !redditData.data.children) {
      console.warn('[Reddit Extractor] No posts found in Reddit JSON response');
      console.log('[Reddit Extractor] Response structure:', JSON.stringify(redditData, null, 2).substring(0, 500));
      return comments;
    }
    
    const posts = redditData.data.children;
    console.log(`[Reddit Extractor] Found ${posts.length} posts to process`);
    
    for (const post of posts.slice(0, 30)) { // Limit to 30 posts per page
      if (!post.data) continue;
      
      const postData = post.data;
      
      // Extract main post as a comment
      if (postData.selftext && postData.selftext.trim().length > 10) {
        const languageCode = detectLanguageHeuristic(postData.selftext);
        console.log('[Reddit Extractor] Using cost-optimized heuristic language detection:', languageCode);
        
        comments.push({
          sessionId: '', // Will be set by caller
          sourceUrl: url,
          anchorUrl: `https://reddit.com${postData.permalink}`,
          username: postData.author || 'unknown',
          content: `${postData.title}\n\n${postData.selftext}`.trim(),
          datePosted: postData.created_utc ? new Date(postData.created_utc * 1000) : undefined,
          languageCode,
          website: 'reddit',
          metadata: { 
            extractedAt: new Date().toISOString(),
            postType: 'post',
            subreddit: postData.subreddit,
            score: postData.score || 0,
            numComments: postData.num_comments || 0,
            postId: postData.id
          }
        });
      }
      
      // Also extract post title as a separate comment if it's meaningful
      if (postData.title && postData.title.trim().length > 10 && 
          (!postData.selftext || postData.selftext.trim().length === 0)) {
        const languageCode = detectLanguageHeuristic(postData.title);
        
        comments.push({
          sessionId: '', // Will be set by caller
          sourceUrl: url,
          anchorUrl: `https://reddit.com${postData.permalink}`,
          username: postData.author || 'unknown',
          content: postData.title.trim(),
          datePosted: postData.created_utc ? new Date(postData.created_utc * 1000) : undefined,
          languageCode,
          website: 'reddit',
          metadata: { 
            extractedAt: new Date().toISOString(),
            postType: 'title',
            subreddit: postData.subreddit,
            score: postData.score || 0,
            numComments: postData.num_comments || 0,
            postId: postData.id
          }
        });
      }
    }
    
    console.log(`[Reddit Extractor] Successfully extracted ${comments.length} Reddit posts/comments`);
    
  } catch (error) {
    console.error('[Reddit Extractor] Error parsing Reddit JSON:', error instanceof Error ? error.message : String(error));
  }

  return comments;
}

// Twitter extraction is now handled by the consolidated TwitterExtractor service
// YouTube extraction is now handled by the YoutubeExtractor service

async function extractStackOverflowComments(html: string, url: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  // Stack Overflow comment extraction
  const commentPattern = /<div[^>]*class="[^"]*comment[^"]*"[^>]*>[\s\S]*?<\/div>/g;
  const userPattern = /<a[^>]*href="\/users\/[^"]*"[^>]*>([^<]+)<\/a>/;
  const contentPattern = /<span[^>]*class="[^"]*comment-copy[^"]*"[^>]*>([\s\S]*?)<\/span>/;
  const scorePattern = /<span[^>]*class="[^"]*comment-score[^"]*"[^>]*>(\d+)<\/span>/;

  const matches = html.match(commentPattern) || [];
  
  for (const match of matches.slice(0, 40)) {
    const userMatch = match.match(userPattern);
    const contentMatch = match.match(contentPattern);
    const scoreMatch = match.match(scorePattern);

    if (contentMatch) {
      const content = contentMatch[1].replace(/<[^>]*>/g, '').trim();
      if (content.length > 10) {
        const languageCode = detectLanguageHeuristic(content);
        console.log('[StackOverflow Extractor] Using cost-optimized heuristic language detection:', languageCode);
        
        comments.push({
          sessionId: '',
          sourceUrl: url,
          username: userMatch?.[1] || 'anonymous',
          content,
          languageCode,
          website: 'stackoverflow',
          metadata: { 
            extractedAt: new Date().toISOString(),
            score: scoreMatch ? parseInt(scoreMatch[1]) : 0
          }
        });
      }
    }
  }

  return comments;
}

async function extractGenericComments(html: string, url: string, website: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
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
        const languageCode = detectLanguageHeuristic(content);
        console.log('[Generic Extractor] Using cost-optimized heuristic language detection:', languageCode);
        
        comments.push({
          sessionId: '',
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

// Worker main logic
parentPort?.on('message', async ({ sessionId }) => {
  try {
    // Get next item from crawl queue
    const crawlItem = await storage.getNextCrawlItem(sessionId);
    
    if (!crawlItem) {
      parentPort?.postMessage({
        type: 'complete',
        sessionId,
        data: { message: 'No more items to crawl' }
      });
      return;
    }

    // Send progress update
    parentPort?.postMessage({
      type: 'progress',
      sessionId,
      data: { currentUrl: crawlItem.url, website: crawlItem.website }
    });

    // Crawl the URL
    const extractedComments = await crawlUrl(crawlItem.url, crawlItem.website, sessionId);
    
    // Save comments to database
    for (const comment of extractedComments) {
      comment.sessionId = sessionId;
      
      try {
        const savedComment = await storage.createComment(comment);
        
        // Notify about new comment
        parentPort?.postMessage({
          type: 'comment',
          sessionId,
          data: savedComment
        });
      } catch (error) {
        console.error('Error saving comment:', error);
      }
    }

    // Mark crawl item as processed
    await storage.markCrawlItemProcessed(crawlItem.id);

    // Update session stats
    const stats = await storage.getSessionStats(sessionId);
    await storage.updateResearchSession(sessionId, {
      totalComments: stats.totalComments,
      pagesCrawled: stats.pagesCrawled
    });

    // Send completion message for this URL
    parentPort?.postMessage({
      type: 'progress',
      sessionId,
      data: { 
        completedUrl: crawlItem.url, 
        commentsFound: extractedComments.length,
        totalComments: stats.totalComments
      }
    });

    // Process next item
    setTimeout(() => {
      parentPort?.postMessage({ type: 'continue', sessionId });
    }, 2000); // 2 second delay between requests for rate limiting

  } catch (error) {
    console.error('Worker error:', error);
    parentPort?.postMessage({
      type: 'error',
      sessionId,
      data: { message: 'Crawling error', error: error instanceof Error ? error.message : String(error) }
    });
  }
});
