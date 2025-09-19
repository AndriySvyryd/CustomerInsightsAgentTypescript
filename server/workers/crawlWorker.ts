import { parentPort } from 'worker_threads';
import { storage } from '../storage';
import { getTwitterExtractor } from '../services/twitter-extractor';
import { getYoutubeExtractor } from '../services/youtube-extractor';
import { vectorDbService } from '../services/vectordb';
import type { InsertComment } from '@shared/schema';
import { parse } from 'node-html-parser';
import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import { htmlToText } from 'html-to-text';
import TurndownService from 'turndown';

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
    const hasSpecialHandler = ['reddit', 'twitter', 'youtube', 'stackoverflow'].includes(website);

    if (hasSpecialHandler) {
      console.log(`[Dual Extraction] Running both API and generic extraction for ${website}: ${url}`);
      
      // Run API extraction and generic extraction in parallel
      const [apiComments, genericComments] = await Promise.allSettled([
        extractWithSpecialHandler(website, content, url, sessionId, isJson),
        extractGenericComments(content, url, website)
      ]);
      
      // Collect results from both extraction methods
      if (apiComments.status === 'fulfilled') {
        console.log(`[Dual Extraction] API extraction found ${apiComments.value.length} comments`);
        comments.push(...apiComments.value);
      } else {
        console.log(`[Dual Extraction] API extraction failed:`, apiComments.reason);
      }
      
      if (genericComments.status === 'fulfilled') {
        console.log(`[Dual Extraction] Generic extraction found ${genericComments.value.length} comments`);
        comments.push(...genericComments.value);
      } else {
        console.log(`[Dual Extraction] Generic extraction failed:`, genericComments.reason);
      }
      
      // Deduplicate the combined results
      const deduplicatedComments = deduplicateComments(comments);
      console.log(`[Dual Extraction] Combined: ${comments.length} comments, after deduplication: ${deduplicatedComments.length} comments`);
      
      return deduplicatedComments;
    } else {
      // For other websites, use generic extraction only
      comments.push(...await extractGenericComments(content, url, website));
      return comments;
    }
  } catch (error) {
    console.error(`Error crawling ${url}:`, error);
    return [];
  }
}

// Helper function to handle API extraction for websites with special handlers
async function extractWithSpecialHandler(
  website: string, 
  content: string, 
  url: string, 
  sessionId: string, 
  isJson: boolean
): Promise<InsertComment[]> {
  console.log(`[Special Handler] Extracting from ${website} using API method`);
  
  switch (website) {
    case 'reddit':
      if (isJson) {
        return await extractRedditComments(content, url);
      } else {
        console.error('[Reddit Extractor] Failed to get JSON content for Reddit URL');
        return [];
      }
    case 'twitter':
      const twitterExtractor = getTwitterExtractor();
      return await twitterExtractor.extractTweets(url, sessionId);
    case 'youtube':
      const youtubeExtractor = getYoutubeExtractor();
      return await youtubeExtractor.extractComments(url, sessionId);
    case 'stackoverflow':
      return await extractStackOverflowComments(content, url);
    default:
      return [];
  }
}

// Helper function to deduplicate comments based on content similarity
function deduplicateComments(comments: InsertComment[]): InsertComment[] {
  if (comments.length <= 1) return comments;
  
  console.log(`[Deduplication] Starting with ${comments.length} comments`);
  
  const deduplicated: InsertComment[] = [];
  const seenContent = new Set<string>();
  
  for (const comment of comments) {
    // Create normalized content for comparison
    const normalizedContent = comment.content
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[^a-z0-9\s]/g, '')
      .trim();
    
    // Skip if content is too short for meaningful comparison
    if (normalizedContent.length < 20) {
      deduplicated.push(comment);
      continue;
    }
    
    // Check for exact duplicates
    if (seenContent.has(normalizedContent)) {
      console.log(`[Deduplication] Skipping exact duplicate: ${comment.content.substring(0, 50)}...`);
      continue;
    }
    
    // Check for near-duplicates (similarity threshold)
    let isDuplicate = false;
    const seenContentArray = Array.from(seenContent);
    for (const seenContentItem of seenContentArray) {
      if (calculateSimilarity(normalizedContent, seenContentItem) > 0.85) {
        console.log(`[Deduplication] Skipping similar content: ${comment.content.substring(0, 50)}...`);
        isDuplicate = true;
        break;
      }
    }
    
    if (!isDuplicate) {
      seenContent.add(normalizedContent);
      deduplicated.push(comment);
    }
  }
  
  console.log(`[Deduplication] Reduced from ${comments.length} to ${deduplicated.length} comments`);
  return deduplicated;
}

// Simple similarity calculation using Jaccard similarity
function calculateSimilarity(text1: string, text2: string): number {
  const words1 = new Set(text1.split(' ').filter(w => w.length > 2));
  const words2 = new Set(text2.split(' ').filter(w => w.length > 2));
  
  const words1Array = Array.from(words1);
  const words2Array = Array.from(words2);
  
  const intersection = new Set(words1Array.filter(x => words2.has(x)));
  const union = new Set([...words1Array, ...words2Array]);
  
  return union.size === 0 ? 0 : intersection.size / union.size;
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
  console.log(`[Generic Extractor] HTML contains key GitHub classes:`);
  console.log(`- markdown-body: ${html.includes('markdown-body')}`);
  console.log(`- comment-body: ${html.includes('comment-body')}`);
  console.log(`- js-comment-body: ${html.includes('js-comment-body')}`);
  console.log(`- timeline-comment: ${html.includes('timeline-comment')}`);
  console.log(`- issue-body: ${html.includes('issue-body')}`);
  
  // Try modern extraction libraries first
  try {
    const libraryResults = await tryModernExtractionLibraries(html, url, website);
    if (libraryResults.length > 0) {
      console.log(`[Generic Extractor] Modern libraries found ${libraryResults.length} results`);
      comments.push(...libraryResults);
      // Return early if we found good content
      if (libraryResults.length >= 3) {
        return comments;
      }
    }
  } catch (error) {
    console.log(`[Generic Extractor] Modern libraries failed:`, error instanceof Error ? error.message : String(error));
  }
  
  // Extremely aggressive extraction strategies for GitHub
  const extractionStrategies = [
    // Strategy 1: Ultra-specific GitHub patterns
    {
      name: 'GitHub Ultra-Specific',
      patterns: [
        // Exact GitHub comment patterns
        /<div[^>]*class="[^"]*js-comment-body[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*comment-body[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*timeline-comment-group[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*timeline-comment[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*issue-body[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*js-discussion[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
      ]
    },
    
    // Strategy 2: GitHub markdown content
    {
      name: 'GitHub Markdown',
      patterns: [
        /<div[^>]*class="[^"]*markdown-body[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<div[^>]*class="[^"]*markdown[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
        /<task-lists[^>]*>([\s\S]*?)<\/task-lists>/gi,
      ]
    },
    
    // Strategy 3: Any div with meaningful content (very broad)
    {
      name: 'Broad Div Content',
      patterns: [
        // Any div with substantial content
        /<div[^>]*>([\s\S]{150,3000}?)<\/div>/gi,
      ]
    },
    
    // Strategy 4: Text-based extraction (paragraphs, etc.)
    {
      name: 'Text Elements',
      patterns: [
        /<p[^>]*>([\s\S]{50,2000}?)<\/p>/gi,
        /<span[^>]*>([\s\S]{100,1500}?)<\/span>/gi,
        /<li[^>]*>([\s\S]{50,1000}?)<\/li>/gi,
        /<td[^>]*>([\s\S]{50,1000}?)<\/td>/gi,
      ]
    },
    
    // Strategy 5: Ultra-aggressive catch-all
    {
      name: 'Ultimate Fallback',
      patterns: [
        // Match any substantial text content between any tags
        />([\s\S]{200,2000}?)</gi,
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
        
        // Enhanced filtering to catch error messages and low-quality content
        const skipPatterns = [
          // Navigation and UI elements
          /^(home|login|register|about|contact|privacy|terms|subscribe|follow|share)$/i,
          /^(edit|delete|save|cancel|close|open)$/i,
          /^(next|previous|back|more|less|show|hide)$/i,
          
          // Error messages and loading states
          /^(loading|wait|please wait|error|uh oh|oops|sorry)$/i,
          /\b(error while loading|please reload|something went wrong|page not found)\b/i,
          /\b(uh oh!\s*there was an error|could not load|failed to load)\b/i,
          /\b(try again|refresh|reload|network error|server error)\b/i,
          /\b(400|401|403|404|500|502|503|504)\b/, // HTTP error codes
          
          // Empty or near-empty content
          /^\d+$/, // Just numbers
          /^[\s.,;:!?'"()\-\[\]{}]+$/, // Only punctuation
          /^[\s]*$/, // Only whitespace
          /^(\s*\n\s*)+$/, // Only whitespace and newlines
          /^(.)\1{10,}$/, // Repeated characters (like "................")
          
          // Copyright and legal
          /^(©|\(c\)|copyright)$/i,
          
          // Common non-content elements
          /^(sign in|log in|log out|logout|menu|search|filter|sort)$/i,
          
          // Too short generic phrases
          /^.{1,10}$/, // Less than 10 characters
          
          // Common placeholder text
          /^(lorem ipsum|placeholder|example|sample|test|demo)$/i,
        ];
        
        const shouldSkip = skipPatterns.some(pattern => pattern.test(content));
        
        // Content quality requirements (allow whitespace-heavy content but clean it up)
        if (!shouldSkip && content.length >= 20 && content.length <= 8000) {
          // More selective discussion indicators
          const discussionIndicators = [
            // Basic discussion/issue words
            /\b(issue|problem|error|bug|fix|help|solution|question|answer|comment)\b/i,
            /\b(think|believe|opinion|experience|feel|suggest|recommend|need|want)\b/i,
            
            // Technical terms (must be accompanied by other context)
            /\b(code|function|method|class|variable|database|query|api|library|framework)\b/i,
            /\b(version|update|upgrade|install|configure|setup|deploy|build|test)\b/i,
            /\b(entity|core|framework|dotnet|microsoft|github|repository|project)\b/i,
            
            // Personal pronouns with context (more than just the pronoun)
            /\b(I|we|you|they)\s+\w+\s+\w+/i, // Pronoun followed by at least 2 more words
            
            // Questions and interactions with substance
            /\w+.*\?/, // Question with meaningful content before the ?
            /\b(thanks|thank you)\s+\w+/i, // Thanks with additional context
            
            // Technical discussions - versions, references, etc
            /\b(v?\d+\.\d+|\d{4}|#\d+)\b/,
            
            // Code-like patterns with surrounding context
            /\w+[{}\[\]();]\w*/,
            
            // Multiple sentences (actual discussion)
            /[.!?]\s+[A-Z]\w+/,
            
            // Only consider longer content meaningful if it has good structure
            content.length > 100 && (/[.!?]/.test(content) || /\b(and|but|however|therefore|because)\b/i.test(content)),
          ];
          
          const hasDiscussionContent = discussionIndicators.some(indicator => {
            if (typeof indicator === 'boolean') return indicator;
            return indicator.test(content);
          });
          
          if (hasDiscussionContent) {
            // Final quality check - ensure content has some structure and isn't fragmented
            const wordCount = content.split(/\s+/).length;
            const averageWordLength = (content.replace(/\s/g, '').length) / wordCount;
            const hasReasonableStructure = wordCount >= 5 && averageWordLength >= 2;
            
            if (hasReasonableStructure) {
              // Clean up excessive whitespace before indexing
              const cleanedContent = content
                .replace(/\s+/g, ' ')  // Replace multiple whitespace with single space
                .replace(/\n\s*\n/g, '\n') // Remove empty lines
                .trim();
              
              const languageCode = detectLanguageHeuristic(cleanedContent);
              console.log(`[Generic Extractor] Found quality content via ${strategy.name} (${cleanedContent.length} chars, ${wordCount} words):`, cleanedContent.substring(0, 150) + '...');
              
              comments.push({
                sessionId: '',
                sourceUrl: url,
                content: cleanedContent,
                languageCode,
                website: 'custom',
                metadata: { 
                  extractedAt: new Date().toISOString(),
                  extractionStrategy: strategy.name,
                  contentLength: cleanedContent.length,
                  wordCount: wordCount,
                  originalLength: content.length
                }
              });
            } else {
              console.log(`[Generic Extractor] Rejected content (poor structure, ${wordCount} words, avg ${averageWordLength.toFixed(1)} chars/word):`, content.substring(0, 100) + '...');
            }
          } else {
            console.log(`[Generic Extractor] Rejected content (no discussion indicators, ${content.length} chars):`, content.substring(0, 100) + '...');
          }
        } else if (!shouldSkip) {
          console.log(`[Generic Extractor] Rejected content (bad length ${content.length}):`, content.substring(0, 80) + '...');
        } else {
          console.log(`[Generic Extractor] Rejected content (skip pattern):`, content.substring(0, 50) + '...');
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

async function tryModernExtractionLibraries(html: string, url: string, website: string): Promise<InsertComment[]> {
  const results: InsertComment[] = [];
  console.log(`[Modern Libraries] Starting extraction for ${url}`);
  
  try {
    // Strategy 1: Mozilla Readability (best for article content)
    console.log(`[Modern Libraries] Trying Mozilla Readability...`);
    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();
    
    if (article && article.textContent && article.textContent.length > 100) {
      console.log(`[Modern Libraries] Readability found article content (${article.textContent.length} chars)`);
      const languageCode = detectLanguageHeuristic(article.textContent);
      results.push({
        sessionId: '',
        sourceUrl: url,
        content: cleanText(article.textContent),
        languageCode,
        website: 'custom',
        metadata: { 
          extractedAt: new Date().toISOString(),
          extractionStrategy: 'Mozilla Readability',
          contentLength: article.textContent.length
        }
      });
    }
  } catch (error) {
    console.log(`[Modern Libraries] Readability failed:`, error instanceof Error ? error.message : String(error));
  }
  
  try {
    // Strategy 2: node-html-parser with comment extraction
    console.log(`[Modern Libraries] Trying node-html-parser...`);
    const root = parse(html, {
      comment: true,
      blockTextElements: {
        script: false,
        noscript: false,
        style: false,
      }
    });
    
    // Extract GitHub-specific comment structures
    const githubSelectors = [
      '.js-comment-body',
      '.comment-body', 
      '.timeline-comment',
      '.issue-body',
      '.markdown-body',
      '.js-discussion',
      '[data-testid="issue-body"]',
      '[data-testid="comment-body"]',
    ];
    
    for (const selector of githubSelectors) {
      const elements = root.querySelectorAll(selector);
      console.log(`[Modern Libraries] Found ${elements.length} elements for selector: ${selector}`);
      
      for (const element of elements) {
        const text = element.innerText || element.text;
        if (text && text.length > 50 && text.length < 5000) {
          const cleanedText = cleanText(text);
          if (cleanedText.length > 30) {
            console.log(`[Modern Libraries] node-html-parser found content (${cleanedText.length} chars): ${cleanedText.substring(0, 100)}...`);
            const languageCode = detectLanguageHeuristic(cleanedText);
            results.push({
              sessionId: '',
              sourceUrl: url,
              content: cleanedText,
              languageCode,
              website: 'custom',
              metadata: { 
                extractedAt: new Date().toISOString(),
                extractionStrategy: `node-html-parser-${selector}`,
                contentLength: cleanedText.length
              }
            });
          }
        }
      }
    }
  } catch (error) {
    console.log(`[Modern Libraries] node-html-parser failed:`, error instanceof Error ? error.message : String(error));
  }
  
  try {
    // Strategy 3: html-to-text for better text extraction
    console.log(`[Modern Libraries] Trying html-to-text conversion...`);
    const textContent = htmlToText(html, {
      wordwrap: false,
      selectors: [
        { selector: 'script', format: 'skip' },
        { selector: 'style', format: 'skip' },
        { selector: '.js-comment-body', options: { uppercase: false } },
        { selector: '.comment-body', options: { uppercase: false } },
        { selector: '.timeline-comment', options: { uppercase: false } },
        { selector: '.issue-body', options: { uppercase: false } },
        { selector: '.markdown-body', options: { uppercase: false } },
      ]
    });
    
    // Split by lines and extract meaningful paragraphs
    const paragraphs = textContent
      .split('\n\n')
      .map(p => p.trim())
      .filter(p => p.length > 100 && p.length < 3000)
      .filter(p => {
        // Check for discussion indicators
        return /\b(issue|problem|error|bug|fix|help|solution|question|answer|think|believe|experience)\b/i.test(p) ||
               /\b(entity|framework|core|database|dotnet|github)\b/i.test(p) ||
               p.includes('?') ||
               p.length > 200;
      });
    
    console.log(`[Modern Libraries] html-to-text found ${paragraphs.length} meaningful paragraphs`);
    
    for (const paragraph of paragraphs.slice(0, 10)) { // Limit to 10 best paragraphs
      const cleanedText = cleanText(paragraph);
      if (cleanedText.length > 50) {
        console.log(`[Modern Libraries] html-to-text found paragraph (${cleanedText.length} chars): ${cleanedText.substring(0, 100)}...`);
        const languageCode = detectLanguageHeuristic(cleanedText);
        results.push({
          sessionId: '',
          sourceUrl: url,
          content: cleanedText,
          languageCode,
          website: 'custom',
          metadata: { 
            extractedAt: new Date().toISOString(),
            extractionStrategy: 'html-to-text',
            contentLength: cleanedText.length
          }
        });
      }
    }
  } catch (error) {
    console.log(`[Modern Libraries] html-to-text failed:`, error instanceof Error ? error.message : String(error));
  }
  
  console.log(`[Modern Libraries] Total results: ${results.length}`);
  return results;
}

function cleanText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\x00-\x1F\x7F-\x9F]/g, '') // Remove control characters
    .replace(/\n\s*\n/g, '\n') // Collapse multiple newlines
    .replace(/\t+/g, ' ') // Replace tabs with spaces
    .replace(/^\s+|\s+$/gm, '') // Trim each line
    .trim();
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
