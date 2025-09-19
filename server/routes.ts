import type { Express } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { storage } from "./storage";
import { insertResearchSessionSchema, insertQuestionSchema } from "@shared/schema";
import { crawlerService } from "./services/crawler";
import { openaiService } from "./services/openai";
import { vectorDbService } from "./services/vectordb";
import { subredditDiscoveryService } from "./services/subreddit-discovery";
import { retryManager } from "./services/retry-manager";

export async function registerRoutes(app: Express): Promise<Server> {
  const httpServer = createServer(app);
  
  // WebSocket server for real-time updates
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  
  const clients = new Map<string, WebSocket>();

  wss.on('connection', (ws, req) => {
    const sessionId = new URL(req.url!, `http://${req.headers.host}`).searchParams.get('sessionId');
    
    if (sessionId) {
      clients.set(sessionId, ws);
      
      ws.on('close', () => {
        clients.delete(sessionId);
      });
    }
  });

  // Helper function to broadcast updates
  const broadcastUpdate = (sessionId: string, data: any) => {
    const client = clients.get(sessionId);
    if (client && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(data));
    }
  };

  // Research Sessions
  app.get('/api/sessions', async (req, res) => {
    try {
      const sessions = await storage.getAllResearchSessions();
      res.json(sessions);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch sessions' });
    }
  });

  app.get('/api/sessions/:id', async (req, res) => {
    try {
      const session = await storage.getResearchSession(req.params.id);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }
      res.json(session);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch session' });
    }
  });

  app.post('/api/sessions', async (req, res) => {
    try {
      // Process customWebsites to extract domains before validation
      const processedData = { ...req.body };
      
      if (processedData.customWebsites && Array.isArray(processedData.customWebsites)) {
        const customDomains = [];
        
        for (const url of processedData.customWebsites) {
          try {
            // Validate that the URL is proper HTTP/HTTPS
            const parsedUrl = new URL(url);
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
              console.warn(`[Session Creation] Skipping invalid URL protocol: ${url}`);
              continue;
            }
            
            // Extract domain using URL hostname
            const domain = parsedUrl.hostname;
            customDomains.push({
              originalUrl: url,
              domain: domain
            });
          } catch (urlError) {
            const errorMessage = urlError instanceof Error ? urlError.message : 'Unknown error';
            console.warn(`[Session Creation] Skipping invalid URL: ${url}`, errorMessage);
            // Skip invalid URLs gracefully
            continue;
          }
        }
        
        // Create or merge metadata with customDomains
        processedData.metadata = {
          ...(processedData.metadata || {}),
          customDomains: customDomains.length > 0 ? customDomains : undefined
        };
      }
      
      const sessionData = insertResearchSessionSchema.parse(processedData);
      const session = await storage.createResearchSession(sessionData);
      
      // Only start crawling immediately if Reddit is NOT selected
      // If Reddit is selected, wait for subreddit selection first
      const hasReddit = sessionData.websites && sessionData.websites.includes('reddit');
      
      if (!hasReddit) {
        // Start crawling process for non-Reddit sources
        crawlerService.startCrawling(session.id, sessionData, (update) => {
          broadcastUpdate(session.id, update);
        });
      }
      
      res.json(session);
    } catch (error) {
      console.error('[Session Creation] Error creating session:', error);
      res.status(400).json({ error: 'Invalid session data' });
    }
  });

  app.patch('/api/sessions/:id', async (req, res) => {
    try {
      const session = await storage.updateResearchSession(req.params.id, req.body);
      res.json(session);
    } catch (error) {
      res.status(500).json({ error: 'Failed to update session' });
    }
  });

  app.delete('/api/sessions/:id', async (req, res) => {
    try {
      await storage.deleteResearchSession(req.params.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete session' });
    }
  });

  // Questions and RAG
  app.get('/api/sessions/:id/questions', async (req, res) => {
    try {
      const questions = await storage.getQuestionsBySession(req.params.id);
      res.json(questions);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch questions' });
    }
  });

  app.post('/api/sessions/:id/questions', async (req, res) => {
    try {
      const questionData = insertQuestionSchema.parse({
        ...req.body,
        sessionId: req.params.id
      });
      
      const question = await storage.createQuestion(questionData);
      
      // Process question with RAG
      try {
        const { answer, sources } = await vectorDbService.answerQuestion(
          req.params.id,
          questionData.question!
        );
        
        const updatedQuestion = await storage.updateQuestionAnswer(question.id, answer, sources);
        res.json(updatedQuestion);
      } catch (ragError) {
        res.json({ ...question, answer: 'Error processing question with RAG system' });
      }
    } catch (error) {
      res.status(400).json({ error: 'Invalid question data' });
    }
  });

  // Manual embedding generation for existing comments
  app.post('/api/sessions/:id/embed', async (req, res) => {
    try {
      console.log(`Manual embedding generation triggered for session ${req.params.id}`);
      await vectorDbService.embedCommentsForSession(req.params.id);
      res.json({ success: true, message: 'Embedding generation completed' });
    } catch (error) {
      console.error('Error in manual embedding generation:', error);
      res.status(500).json({ error: 'Failed to generate embeddings' });
    }
  });

  // Session Statistics
  app.get('/api/sessions/:id/stats', async (req, res) => {
    try {
      const stats = await storage.getSessionStats(req.params.id);
      const crawlStats = await storage.getCrawlStats(req.params.id);
      const embeddingStats = await storage.getEmbeddingStats(req.params.id);
      
      // Calculate overall progress considering both crawling and embedding steps
      const crawlWeight = 0.7; // 70% for crawling
      const embeddingWeight = 0.3; // 30% for embedding generation
      
      const crawlPercentage = crawlStats.total > 0 ? (crawlStats.processed / crawlStats.total) * 100 : 0;
      const embeddingPercentage = embeddingStats.total > 0 ? (embeddingStats.processed / embeddingStats.total) * 100 : 0;
      
      // Overall progress: weighted average of crawl and embedding progress
      const overallPercentage = Math.round((crawlPercentage * crawlWeight) + (embeddingPercentage * embeddingWeight));
      
      res.json({
        ...stats,
        crawlProgress: {
          total: crawlStats.total,
          processed: crawlStats.processed,
          failed: crawlStats.failed,
          percentage: overallPercentage
        },
        embeddingProgress: {
          total: embeddingStats.total,
          processed: embeddingStats.processed,
          failed: embeddingStats.failed,
          percentage: embeddingStats.total > 0 ? Math.round(embeddingPercentage) : 0
        }
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch session stats' });
    }
  });

  // Comments
  app.get('/api/sessions/:id/comments', async (req, res) => {
    try {
      const comments = await storage.getCommentsBySession(req.params.id);
      res.json(comments);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch comments' });
    }
  });

  // Website Statistics
  app.get('/api/sessions/:id/website-stats', async (req, res) => {
    try {
      const websiteStats = await storage.getWebsiteStats(req.params.id);
      res.json(websiteStats);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch website statistics' });
    }
  });

  // Retry and Cooldown Status
  app.get('/api/sessions/:id/retry-status', async (req, res) => {
    try {
      const cooldownStatuses = await retryManager.getAllCooldownStatuses(req.params.id);
      res.json(cooldownStatuses);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch retry status' });
    }
  });

  app.post('/api/sessions/:id/reset-cooldowns', async (req, res) => {
    try {
      await retryManager.resetAllCooldowns(req.params.id);
      
      // Also reset the Stack Overflow circuit breaker
      try {
        crawlerService.resetStackOverflowCircuitBreaker();
        console.log(`[Routes] Successfully reset StackOverflow circuit breaker for session ${req.params.id}`);
      } catch (circuitBreakerError) {
        console.error(`[Routes] Error resetting StackOverflow circuit breaker for session ${req.params.id}:`, circuitBreakerError);
        // Don't fail the entire operation if just the circuit breaker reset fails
      }
      
      // Broadcast the reset to connected clients
      broadcastUpdate(req.params.id, {
        type: 'retry_status',
        data: { message: 'All cooldowns and circuit breakers reset', cooldowns: [] }
      });
      
      res.json({ success: true, message: 'All cooldowns and circuit breakers reset' });
    } catch (error) {
      console.error(`[Routes] Error resetting cooldowns for session ${req.params.id}:`, error);
      res.status(500).json({ error: 'Failed to reset cooldowns' });
    }
  });

  // Subreddit Discovery and Selection
  app.get('/api/sessions/:id/discover-subreddits', async (req, res) => {
    try {
      const session = await storage.getResearchSession(req.params.id);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      // Clear existing discovered subreddits for this session
      await storage.clearDiscoveredSubreddits(req.params.id);

      // Use query parameter if provided, otherwise fall back to session product
      const searchQuery = req.query.query as string || session.product;

      // Discover new subreddits
      const discoveredSubreddits = await subredditDiscoveryService.discoverSubreddits(searchQuery, req.params.id);
      
      // Save discovered subreddits to database
      const insertData = discoveredSubreddits.map(sr => ({
        sessionId: req.params.id,
        name: sr.name,
        displayName: sr.displayName,
        title: sr.title,
        description: sr.description,
        subscribers: sr.subscribers,
        relevanceScore: sr.relevanceScore
      }));

      await storage.bulkInsertDiscoveredSubreddits(insertData);

      // Return the discovered subreddits
      const saved = await storage.getDiscoveredSubreddits(req.params.id);
      res.json(saved);
    } catch (error) {
      console.error('Error discovering subreddits:', error);
      res.status(500).json({ error: 'Failed to discover subreddits' });
    }
  });

  app.post('/api/sessions/:id/select-subreddits', async (req, res) => {
    try {
      const { subredditNames } = req.body;
      
      if (!Array.isArray(subredditNames)) {
        return res.status(400).json({ error: 'subredditNames must be an array' });
      }

      // Clear existing selections
      await storage.clearSelectedSubreddits(req.params.id);

      // Save new selections
      for (const subredditName of subredditNames) {
        await storage.createSelectedSubreddit({
          sessionId: req.params.id,
          subredditName: subredditName
        });
      }

      const selections = await storage.getSelectedSubreddits(req.params.id);
      res.json(selections);
    } catch (error) {
      res.status(500).json({ error: 'Failed to save subreddit selections' });
    }
  });

  app.get('/api/sessions/:id/selected-subreddits', async (req, res) => {
    try {
      const selections = await storage.getSelectedSubreddits(req.params.id);
      res.json(selections);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch selected subreddits' });
    }
  });

  app.get('/api/sessions/:id/discovered-subreddits', async (req, res) => {
    try {
      const discovered = await storage.getDiscoveredSubreddits(req.params.id);
      res.json(discovered);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch discovered subreddits' });
    }
  });

  app.post('/api/sessions/:id/start-crawling', async (req, res) => {
    try {
      const session = await storage.getResearchSession(req.params.id);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      // Start crawling process with selected subreddits
      crawlerService.startCrawling(session.id, session, (update) => {
        broadcastUpdate(session.id, update);
      });

      res.json({ message: 'Crawling started successfully' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to start crawling' });
    }
  });

  // Database management
  app.post('/api/sessions/:id/refresh', async (req, res) => {
    try {
      const session = await storage.getResearchSession(req.params.id);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      // Restart crawling for this session
      crawlerService.startCrawling(session.id, session, (update) => {
        broadcastUpdate(session.id, update);
      });

      res.json({ message: 'Database refresh started' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to refresh database' });
    }
  });

  app.delete('/api/sessions/:id/clear', async (req, res) => {
    try {
      await storage.deleteResearchSession(req.params.id);
      res.json({ message: 'Database cleared successfully' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to clear database' });
    }
  });

  // Utility endpoint to fetch page titles for link processing
  app.post('/api/fetch-page-title', async (req, res) => {
    try {
      const { url } = req.body;
      
      if (!url || typeof url !== 'string') {
        return res.status(400).json({ error: 'Invalid URL provided' });
      }

      // Validate URL format
      let validUrl: URL;
      try {
        validUrl = new URL(url);
        if (validUrl.protocol !== 'http:' && validUrl.protocol !== 'https:') {
          throw new Error('Invalid protocol');
        }
      } catch {
        return res.status(400).json({ error: 'Invalid URL format' });
      }

      // Fetch the page
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CustomerInsightsBot/1.0)',
        },
        signal: AbortSignal.timeout(10000), // 10 second timeout
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const html = await response.text();
      
      // Extract title from HTML
      const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
      const title = titleMatch ? titleMatch[1].trim() : validUrl.hostname;
      
      // Clean up the title
      const cleanTitle = title
        .replace(/\s+/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .trim();

      res.json({ 
        title: cleanTitle || validUrl.hostname,
        url: url
      });
    } catch (error) {
      console.error('Error fetching page title:', error);
      
      // Fallback to hostname
      try {
        const urlObj = new URL(req.body.url);
        res.json({ 
          title: urlObj.hostname,
          url: req.body.url
        });
      } catch {
        res.status(500).json({ error: 'Failed to fetch page title' });
      }
    }
  });

  return httpServer;
}
