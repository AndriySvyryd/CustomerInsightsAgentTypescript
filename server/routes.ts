import type { Express } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { storage } from "./storage";
import { insertResearchSessionSchema, insertQuestionSchema } from "@shared/schema";
import { crawlerService } from "./services/crawler";
import { openaiService } from "./services/openai";
import { vectorDbService } from "./services/vectordb";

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
      const sessionData = insertResearchSessionSchema.parse(req.body);
      const session = await storage.createResearchSession(sessionData);
      
      // Start crawling process
      crawlerService.startCrawling(session.id, sessionData, (update) => {
        broadcastUpdate(session.id, update);
      });
      
      res.json(session);
    } catch (error) {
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

  // Session Statistics
  app.get('/api/sessions/:id/stats', async (req, res) => {
    try {
      const stats = await storage.getSessionStats(req.params.id);
      const crawlStats = await storage.getCrawlStats(req.params.id);
      
      res.json({
        ...stats,
        crawlProgress: {
          total: crawlStats.total,
          processed: crawlStats.processed,
          failed: crawlStats.failed,
          percentage: crawlStats.total > 0 ? Math.round((crawlStats.processed / crawlStats.total) * 100) : 0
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

  return httpServer;
}
