import { parentPort } from 'worker_threads';
import { storage } from '../storage';
import { getTwitterExtractor } from '../services/twitter-extractor';
import { getYoutubeExtractor } from '../services/youtube-extractor';
import { vectorDbService } from '../services/vectordb';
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
    
    let response: Response;
    let content: string;
    let isJson = false;
    
    // Handle Reddit specifically with OAuth authentication
    if (website === 'reddit') {
      const { redditAuth } = await import('../services/reddit-auth');
      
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
        
        content = await response.text();
        isJson = true;
        console.log('[Reddit Extractor] Successfully received authenticated JSON response');
        
      } catch (error) {
        console.error('[Reddit Extractor] OAuth authentication failed:', error);
        throw new Error(`Reddit API access denied (HTTP 403). This may be due to rate limiting or authentication requirements. The app will continue with other data sources.`);
      }
    } else {
      // For other websites, use standard fetch
      response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CustomerInsightsBot/1.0)',
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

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
    
    // Limit to fewer posts to accommodate comment extraction
    for (const post of posts.slice(0, 10)) { // Reduced from 30 to 10 posts to manage API limits
      if (!post.data) continue;
      
      const postData = post.data;
      
      // Extract main post as a comment
      if (postData.selftext && postData.selftext.trim().length > 10) {
        const languageCode = detectLanguageHeuristic(postData.selftext);
        console.log('[Reddit Extractor] Using cost-optimized heuristic language detection:', languageCode);
        
        comments.push({
          sessionId: '', // Will be set by caller
          sourceUrl: url,
          anchorUrl: `https://www.reddit.com${postData.permalink}`,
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
          anchorUrl: `https://www.reddit.com${postData.permalink}`,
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

      // Extract individual comments from this post
      try {
        const postComments = await extractCommentsFromPost(postData);
        comments.push(...postComments);
      } catch (error) {
        console.error(`[Reddit Extractor] Failed to extract comments from post ${postData.id}:`, error);
      }
    }
    
    console.log(`[Reddit Extractor] Successfully extracted ${comments.length} Reddit posts/comments`);
    
  } catch (error) {
    console.error('[Reddit Extractor] Error parsing Reddit JSON:', error instanceof Error ? error.message : String(error));
  }

  return comments;
}

// Extract individual comments from a Reddit post
async function extractCommentsFromPost(postData: any): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  try {
    // Import Reddit auth service
    const { redditAuth } = await import('../services/reddit-auth');
    
    // Construct comments URL for this specific post
    const commentsUrl = `https://oauth.reddit.com/r/${postData.subreddit}/comments/${postData.id}?limit=50&depth=2&sort=confidence`;
    
    console.log(`[Reddit Extractor] Fetching comments for post ${postData.id} from ${postData.subreddit}`);
    
    // Make authenticated request to get comments
    const response = await redditAuth.makeAuthenticatedRequest(commentsUrl);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const commentsData = await response.json();
    
    // Reddit comments API returns an array: [post_data, comments_data]
    if (!Array.isArray(commentsData) || commentsData.length < 2) {
      console.warn(`[Reddit Extractor] Unexpected comments response structure for post ${postData.id}`);
      return comments;
    }
    
    const commentsListing = commentsData[1]; // Second element contains comments
    
    if (!commentsListing?.data?.children) {
      console.warn(`[Reddit Extractor] No comments found for post ${postData.id}`);
      return comments;
    }
    
    // Process comments recursively
    const processComment = (commentItem: any) => {
      if (!commentItem.data || commentItem.kind !== 't1') return; // Only process comment objects
      
      const comment = commentItem.data;
      
      // Skip deleted/removed comments and very short ones
      if (!comment.body || comment.body === '[deleted]' || comment.body === '[removed]' || comment.body.trim().length <= 10) {
        return;
      }
      
      // Detect language
      const languageCode = detectLanguageHeuristic(comment.body);
      
      // Create comment with proper anchor URL format
      const anchorUrl = `https://www.reddit.com/r/${postData.subreddit}/comments/${postData.id}/comment/${comment.id}/`;
      
      comments.push({
        sessionId: '', // Will be set by caller
        sourceUrl: `https://www.reddit.com/r/${postData.subreddit}/comments/${postData.id}`,
        anchorUrl,
        username: comment.author || 'unknown',
        content: comment.body.trim(),
        datePosted: comment.created_utc ? new Date(comment.created_utc * 1000) : undefined,
        languageCode,
        website: 'reddit',
        metadata: {
          extractedAt: new Date().toISOString(),
          postType: 'comment',
          subreddit: postData.subreddit,
          postId: postData.id,
          commentId: comment.id,
          score: comment.score || 0,
          isStickied: comment.stickied || false,
          gilded: comment.gilded || 0
        }
      });
      
      // Process replies recursively (limited depth)
      if (comment.replies && comment.replies.data && comment.replies.data.children) {
        for (const reply of comment.replies.data.children.slice(0, 10)) { // Limit replies
          processComment(reply);
        }
      }
    };
    
    // Process top-level comments (limit to 50)
    for (const commentItem of commentsListing.data.children.slice(0, 50)) {
      processComment(commentItem);
    }
    
    console.log(`[Reddit Extractor] Extracted ${comments.length} comments from post ${postData.id}`);
    
  } catch (error) {
    console.error(`[Reddit Extractor] Error fetching comments for post ${postData.id}:`, error);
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
  console.log(`[Generic Extractor] Starting extraction for ${url}`);
  
  // Add debugging to see what HTML we're working with
  console.log(`[Generic Extractor] HTML length: ${html.length}`);
  console.log(`[Generic Extractor] HTML preview:`, html.substring(0, 500));
  
  // Super aggressive extraction strategies
  const extractionStrategies = [
    // Strategy 1: Ultra-flexible GitHub patterns
    {
      name: 'GitHub Aggressive',
      patterns: [
        // Any div with comment-related content
        /<div[^>]*(?:comment|issue|timeline|discussion|body|description)[^>]*>([\s\S]{50,2000}?)<\/div>/gi,
        // Markdown bodies with more flexible matching
        /<div[^>]*markdown[^>]*>([\s\S]{50,2000}?)<\/div>/gi,
        // GitHub issue/PR content areas
        /<div[^>]*(?:js-|timeline-|issue-)[^>]*>([\s\S]{50,2000}?)<\/div>/gi,
        // Any substantial div content
        /<div[^>]*class="[^"]*(?:Box|px-3|py-2|border|markdown)[^"]*"[^>]*>([\s\S]{50,2000}?)<\/div>/gi,
        // Article and section tags with substantial content
        /<(?:article|section)[^>]*>([\s\S]{50,2000}?)<\/(?:article|section)>/gi,
      ]
    },
    
    // Strategy 2: Paragraph and text content extraction
    {
      name: 'Text Content',
      patterns: [
        // Multiple paragraphs with meaningful content
        /<p[^>]*>([\s\S]{30,1000}?)<\/p>/gi,
        // Divs with substantial text content
        /<div[^>]*>([\s\S]{100,2000}?)<\/div>/gi,
        // Spans with longer content
        /<span[^>]*>([\s\S]{50,1000}?)<\/span>/gi,
        // List items with content
        /<li[^>]*>([\s\S]{30,1000}?)<\/li>/gi,
      ]
    },
    
    // Strategy 3: Catch-all extraction
    {
      name: 'Catch-All',
      patterns: [
        // Any tag with substantial text content (very aggressive)
        /<[^>]*>([\s\S]{100,3000}?)<\/[^>]*>/gi,
      ]
    }
  ];

  // Try each strategy
  for (const strategy of extractionStrategies) {
    console.log(`[Generic Extractor] Trying strategy: ${strategy.name}`);
    
    for (const pattern of strategy.patterns) {
      const matches = html.match(pattern) || [];
      console.log(`[Generic Extractor] Pattern found ${matches.length} matches`);
      
      for (const match of matches.slice(0, 50)) {
        // Clean up HTML and extract meaningful text
        let content = match
          // Remove HTML tags but preserve structure
          .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
          .replace(/<svg[^>]*>[\s\S]*?<\/svg>/gi, '') // Remove SVG icons
          .replace(/<[^>]*>/g, ' ')
          // Clean up whitespace and special characters
          .replace(/\s+/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/&#x27;/g, "'")
          .replace(/&#x2F;/g, '/')
          .trim();
        
        // More permissive filtering - only skip obvious non-content
        const skipPatterns = [
          /^(home|login|register|about|contact|privacy|terms|subscribe|follow|share|edit|delete|save|cancel)$/i,
          /^(next|previous|back|more|less|expand|collapse|show|hide|toggle)$/i,
          /^\d+$/, // Just numbers
          /^[\s.,;:!?'"()\-\[\]{}]*$/, // Just punctuation
          /^(©|\(c\)|copyright|all rights reserved)$/i,
          /^(sign in|sign up|log in|log out)$/i,
          /^(loading|please wait)$/i,
        ];
        
        const shouldSkip = skipPatterns.some(pattern => pattern.test(content));
        
        // Very permissive content requirements
        if (!shouldSkip && content.length >= 20 && content.length <= 5000) {
          // Much more permissive discussion indicators
          const discussionIndicators = [
            // Common discussion words
            /\b(think|believe|opinion|experience|issue|problem|solution|help|question|answer|thanks|please)\b/i,
            /\b(good|bad|better|worse|best|worst|like|dislike|love|hate|recommend|suggest)\b/i,
            /\b(bug|error|feature|improvement|update|version|release|fix|patch|code|implementation)\b/i,
            // Technical content
            /\b(function|method|class|variable|parameter|return|import|export|const|let|var)\b/i,
            /\b(database|table|query|select|insert|update|delete|join|where)\b/i,
            // Multiple sentences
            /[.!?]\s+[A-Z]/,
            // Personal pronouns
            /\b(I|we|you|they|me|us|my|our|your|their)\b/i,
            // Questions
            /\?/,
            // Long meaningful content (likely discussion)
            content.length > 100,
          ];
          
          const hasDiscussionContent = discussionIndicators.some(indicator => {
            if (typeof indicator === 'boolean') return indicator;
            return indicator.test(content);
          });
          
          if (hasDiscussionContent) {
            const languageCode = detectLanguageHeuristic(content);
            console.log(`[Generic Extractor] Found content via ${strategy.name} (${content.length} chars):`, content.substring(0, 150) + '...');
            
            comments.push({
              sessionId: '',
              sourceUrl: url,
              content,
              languageCode,
              website: 'custom',
              metadata: { 
                extractedAt: new Date().toISOString(),
                extractionStrategy: strategy.name,
                contentLength: content.length
              }
            });
          } else {
            console.log(`[Generic Extractor] Skipped content (no discussion indicators):`, content.substring(0, 100) + '...');
          }
        } else if (!shouldSkip) {
          console.log(`[Generic Extractor] Skipped content (length ${content.length}):`, content.substring(0, 100) + '...');
        }
      }
      
      // If we found good content with this strategy, we can continue or stop
      if (comments.length >= 3) {
        console.log(`[Generic Extractor] Found ${comments.length} comments using ${strategy.name}`);
        // Don't stop - keep trying to get more content
      }
    }
  }
  
  console.log(`[Generic Extractor] Total comments extracted: ${comments.length}`);
  return comments.slice(0, 30); // Increased limit to get more content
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

    // Generate embeddings for the newly added comments
    if (extractedComments.length > 0) {
      try {
        console.log(`Triggering embedding generation for ${extractedComments.length} new comments in session ${sessionId}`);
        await vectorDbService.embedCommentsForSession(sessionId);
      } catch (error) {
        console.error('Error generating embeddings:', error);
        // Don't fail the crawl if embedding fails - embeddings can be retried later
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
