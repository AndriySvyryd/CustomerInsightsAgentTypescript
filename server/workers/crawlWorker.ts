import { parentPort } from 'worker_threads';
import { storage } from '../storage';
import { openaiService } from '../services/openai';
import type { InsertComment } from '@shared/schema';

// Simple web scraping implementation
// Note: In production, you would use proper APIs where available
async function crawlUrl(url: string, website: string): Promise<InsertComment[]> {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CustomerInsightsBot/1.0)',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();
    const comments: InsertComment[] = [];

    // Basic comment extraction based on website
    switch (website) {
      case 'reddit':
        comments.push(...await extractRedditComments(html, url));
        break;
      case 'twitter':
        comments.push(...await extractTwitterComments(html, url));
        break;
      case 'youtube':
        comments.push(...await extractYouTubeComments(html, url));
        break;
      case 'stackoverflow':
        comments.push(...await extractStackOverflowComments(html, url));
        break;
      default:
        comments.push(...await extractGenericComments(html, url, website));
        break;
    }

    return comments;
  } catch (error) {
    console.error(`Error crawling ${url}:`, error);
    return [];
  }
}

async function extractRedditComments(html: string, url: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  // Basic regex patterns for Reddit content extraction
  // In production, you would use proper HTML parsing libraries like Cheerio
  const commentPattern = /<div[^>]*data-testid="comment"[^>]*>[\s\S]*?<\/div>/g;
  const userPattern = /data-testid="comment_author_link"[^>]*>([^<]+)</;
  const contentPattern = /<div[^>]*data-testid="comment"[^>]*>[\s\S]*?<p[^>]*>(.*?)<\/p>/;
  const timestampPattern = /<time[^>]*datetime="([^"]+)"/;

  const matches = html.match(commentPattern) || [];
  
  for (const match of matches.slice(0, 50)) { // Limit to 50 comments per page
    const userMatch = match.match(userPattern);
    const contentMatch = match.match(contentPattern);
    const timestampMatch = match.match(timestampPattern);

    if (contentMatch) {
      const content = contentMatch[1].replace(/<[^>]*>/g, '').trim();
      if (content.length > 10) { // Only meaningful comments
        const languageCode = await openaiService.detectLanguage(content);
        
        comments.push({
          sessionId: '', // Will be set by caller
          sourceUrl: url,
          username: userMatch?.[1] || 'anonymous',
          content,
          datePosted: timestampMatch ? new Date(timestampMatch[1]) : undefined,
          languageCode,
          website: 'reddit',
          metadata: { extractedAt: new Date().toISOString() }
        });
      }
    }
  }

  return comments;
}

async function extractTwitterComments(html: string, url: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  // Basic Twitter/X extraction patterns
  const tweetPattern = /<article[^>]*data-testid="tweet"[^>]*>[\s\S]*?<\/article>/g;
  const userPattern = /data-testid="User-Name"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/;
  const contentPattern = /data-testid="tweetText"[^>]*>[\s\S]*?<span[^>]*>(.*?)<\/span>/;
  const timestampPattern = /<time[^>]*datetime="([^"]+)"/;

  const matches = html.match(tweetPattern) || [];
  
  for (const match of matches.slice(0, 30)) {
    const userMatch = match.match(userPattern);
    const contentMatch = match.match(contentPattern);
    const timestampMatch = match.match(timestampPattern);

    if (contentMatch) {
      const content = contentMatch[1].replace(/<[^>]*>/g, '').trim();
      if (content.length > 10) {
        const languageCode = await openaiService.detectLanguage(content);
        
        comments.push({
          sessionId: '',
          sourceUrl: url,
          username: userMatch?.[1] || 'anonymous',
          content,
          datePosted: timestampMatch ? new Date(timestampMatch[1]) : undefined,
          languageCode,
          website: 'twitter',
          metadata: { extractedAt: new Date().toISOString() }
        });
      }
    }
  }

  return comments;
}

async function extractYouTubeComments(html: string, url: string): Promise<InsertComment[]> {
  const comments: InsertComment[] = [];
  
  // YouTube comments are typically loaded via JavaScript/API
  // This is a simplified extraction that would work on some pages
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
      const languageCode = await openaiService.detectLanguage(content);
      
      comments.push({
        sessionId: '',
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
        const languageCode = await openaiService.detectLanguage(content);
        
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
        const languageCode = await openaiService.detectLanguage(content);
        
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
    const extractedComments = await crawlUrl(crawlItem.url, crawlItem.website);
    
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
