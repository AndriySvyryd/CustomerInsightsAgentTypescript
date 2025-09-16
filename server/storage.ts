import { 
  researchSessions, 
  comments, 
  questions, 
  crawlQueue,
  discoveredSubreddits,
  selectedSubreddits,
  type ResearchSession, 
  type Comment, 
  type Question,
  type CrawlQueue,
  type DiscoveredSubreddit,
  type SelectedSubreddit,
  type InsertResearchSession, 
  type InsertComment, 
  type InsertQuestion,
  type InsertCrawlQueue,
  type InsertDiscoveredSubreddit,
  type InsertSelectedSubreddit
} from "@shared/schema";
import { db } from "./db";
import { eq, desc, and, sql } from "drizzle-orm";

export interface IStorage {
  // Research Sessions
  createResearchSession(session: InsertResearchSession): Promise<ResearchSession>;
  getResearchSession(id: string): Promise<ResearchSession | undefined>;
  getAllResearchSessions(): Promise<ResearchSession[]>;
  updateResearchSession(id: string, updates: Partial<ResearchSession>): Promise<ResearchSession>;
  deleteResearchSession(id: string): Promise<void>;

  // Comments
  createComment(comment: InsertComment): Promise<Comment>;
  getCommentsBySession(sessionId: string): Promise<Comment[]>;
  getCommentsWithEmbeddings(sessionId: string): Promise<Comment[]>;
  updateCommentEmbedding(id: string, embedding: number[]): Promise<void>;
  searchCommentsByVector(sessionId: string, queryVector: number[], limit: number): Promise<Comment[]>;

  // Questions
  createQuestion(question: InsertQuestion): Promise<Question>;
  getQuestionsBySession(sessionId: string): Promise<Question[]>;
  updateQuestionAnswer(id: string, answer: string, sources: any[]): Promise<Question>;

  // Crawl Queue
  addToCrawlQueue(item: InsertCrawlQueue): Promise<CrawlQueue>;
  getNextCrawlItem(sessionId: string): Promise<CrawlQueue | undefined>;
  markCrawlItemProcessed(id: string): Promise<void>;
  markCrawlItemFailed(id: string): Promise<void>;
  getCrawlStats(sessionId: string): Promise<{ total: number; processed: number; failed: number }>;

  // Analytics
  getSessionStats(sessionId: string): Promise<{
    totalComments: number;
    pagesCrawled: number;
    uniqueSources: number;
    languages: string[];
  }>;

  // Website Statistics
  getWebsiteStats(sessionId: string): Promise<Array<{
    website: string;
    count: number;
  }>>;

  // Subreddit Discovery and Selection
  createDiscoveredSubreddit(subreddit: InsertDiscoveredSubreddit): Promise<DiscoveredSubreddit>;
  getDiscoveredSubreddits(sessionId: string): Promise<DiscoveredSubreddit[]>;
  clearDiscoveredSubreddits(sessionId: string): Promise<void>;
  createSelectedSubreddit(subreddit: InsertSelectedSubreddit): Promise<SelectedSubreddit>;
  getSelectedSubreddits(sessionId: string): Promise<SelectedSubreddit[]>;
  clearSelectedSubreddits(sessionId: string): Promise<void>;
  bulkInsertDiscoveredSubreddits(subreddits: InsertDiscoveredSubreddit[]): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  // Research Sessions
  async createResearchSession(session: InsertResearchSession): Promise<ResearchSession> {
    const [created] = await db.insert(researchSessions).values(session).returning();
    return created;
  }

  async getResearchSession(id: string): Promise<ResearchSession | undefined> {
    const [session] = await db.select().from(researchSessions).where(eq(researchSessions.id, id));
    return session || undefined;
  }

  async getAllResearchSessions(): Promise<ResearchSession[]> {
    return await db.select().from(researchSessions).orderBy(desc(researchSessions.createdAt));
  }

  async updateResearchSession(id: string, updates: Partial<ResearchSession>): Promise<ResearchSession> {
    const [updated] = await db
      .update(researchSessions)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(researchSessions.id, id))
      .returning();
    return updated;
  }

  async deleteResearchSession(id: string): Promise<void> {
    await db.delete(researchSessions).where(eq(researchSessions.id, id));
  }

  // Comments
  async createComment(comment: InsertComment): Promise<Comment> {
    const [created] = await db.insert(comments).values(comment).returning();
    return created;
  }

  async getCommentsBySession(sessionId: string): Promise<Comment[]> {
    return await db.select().from(comments).where(eq(comments.sessionId, sessionId));
  }

  async getCommentsWithEmbeddings(sessionId: string): Promise<Comment[]> {
    return await db
      .select()
      .from(comments)
      .where(and(eq(comments.sessionId, sessionId), sql`${comments.embedding} IS NOT NULL`));
  }

  async updateCommentEmbedding(id: string, embedding: number[]): Promise<void> {
    await db
      .update(comments)
      .set({ embedding: embedding as any })
      .where(eq(comments.id, id));
  }

  async searchCommentsByVector(sessionId: string, queryVector: number[], limit: number): Promise<Comment[]> {
    return await db
      .select()
      .from(comments)
      .where(and(
        eq(comments.sessionId, sessionId),
        sql`${comments.embedding} IS NOT NULL`
      ))
      .orderBy(sql`${comments.embedding} <-> ${JSON.stringify(queryVector)}`)
      .limit(limit);
  }

  // Questions
  async createQuestion(question: InsertQuestion): Promise<Question> {
    const [created] = await db.insert(questions).values(question).returning();
    return created;
  }

  async getQuestionsBySession(sessionId: string): Promise<Question[]> {
    return await db
      .select()
      .from(questions)
      .where(eq(questions.sessionId, sessionId))
      .orderBy(desc(questions.createdAt));
  }

  async updateQuestionAnswer(id: string, answer: string, sources: any[]): Promise<Question> {
    const [updated] = await db
      .update(questions)
      .set({ answer, sources })
      .where(eq(questions.id, id))
      .returning();
    return updated;
  }

  // Crawl Queue
  async addToCrawlQueue(item: InsertCrawlQueue): Promise<CrawlQueue> {
    const [created] = await db.insert(crawlQueue).values(item).returning();
    return created;
  }

  async getNextCrawlItem(sessionId: string): Promise<CrawlQueue | undefined> {
    const [item] = await db
      .select()
      .from(crawlQueue)
      .where(and(
        eq(crawlQueue.sessionId, sessionId),
        eq(crawlQueue.processed, false),
        eq(crawlQueue.failed, false)
      ))
      .limit(1);
    return item || undefined;
  }

  async markCrawlItemProcessed(id: string): Promise<void> {
    await db.update(crawlQueue).set({ processed: true }).where(eq(crawlQueue.id, id));
  }

  async markCrawlItemFailed(id: string): Promise<void> {
    await db
      .update(crawlQueue)
      .set({ 
        failed: true, 
        retryCount: sql`${crawlQueue.retryCount} + 1` 
      })
      .where(eq(crawlQueue.id, id));
  }

  async getCrawlStats(sessionId: string): Promise<{ total: number; processed: number; failed: number }> {
    const [stats] = await db
      .select({
        total: sql<number>`count(*)::int`,
        processed: sql<number>`sum(case when ${crawlQueue.processed} then 1 else 0 end)::int`,
        failed: sql<number>`sum(case when ${crawlQueue.failed} then 1 else 0 end)::int`,
      })
      .from(crawlQueue)
      .where(eq(crawlQueue.sessionId, sessionId));
    
    return stats || { total: 0, processed: 0, failed: 0 };
  }

  // Analytics
  async getSessionStats(sessionId: string): Promise<{
    totalComments: number;
    pagesCrawled: number;
    uniqueSources: number;
    languages: string[];
  }> {
    const [commentStats] = await db
      .select({
        totalComments: sql<number>`count(*)::int`,
        uniqueSources: sql<number>`count(distinct ${comments.sourceUrl})::int`,
        languages: sql<string[]>`array_agg(distinct ${comments.languageCode})`,
      })
      .from(comments)
      .where(eq(comments.sessionId, sessionId));

    const [crawlStats] = await db
      .select({
        pagesCrawled: sql<number>`count(*)::int`,
      })
      .from(crawlQueue)
      .where(and(eq(crawlQueue.sessionId, sessionId), eq(crawlQueue.processed, true)));

    return {
      totalComments: commentStats?.totalComments || 0,
      pagesCrawled: crawlStats?.pagesCrawled || 0,
      uniqueSources: commentStats?.uniqueSources || 0,
      languages: commentStats?.languages || [],
    };
  }

  // Website Statistics
  async getWebsiteStats(sessionId: string): Promise<Array<{
    website: string;
    count: number;
  }>> {
    const stats = await db
      .select({
        website: comments.website,
        count: sql<number>`count(*)::int`,
      })
      .from(comments)
      .where(eq(comments.sessionId, sessionId))
      .groupBy(comments.website);
    
    return stats;
  }

  // Subreddit Discovery and Selection
  async createDiscoveredSubreddit(subreddit: InsertDiscoveredSubreddit): Promise<DiscoveredSubreddit> {
    const [created] = await db.insert(discoveredSubreddits).values(subreddit).returning();
    return created;
  }

  async getDiscoveredSubreddits(sessionId: string): Promise<DiscoveredSubreddit[]> {
    return await db
      .select()
      .from(discoveredSubreddits)
      .where(eq(discoveredSubreddits.sessionId, sessionId))
      .orderBy(desc(discoveredSubreddits.relevanceScore));
  }

  async clearDiscoveredSubreddits(sessionId: string): Promise<void> {
    await db.delete(discoveredSubreddits).where(eq(discoveredSubreddits.sessionId, sessionId));
  }

  async createSelectedSubreddit(subreddit: InsertSelectedSubreddit): Promise<SelectedSubreddit> {
    const [created] = await db.insert(selectedSubreddits).values(subreddit).returning();
    return created;
  }

  async getSelectedSubreddits(sessionId: string): Promise<SelectedSubreddit[]> {
    return await db
      .select()
      .from(selectedSubreddits)
      .where(eq(selectedSubreddits.sessionId, sessionId))
      .orderBy(desc(selectedSubreddits.createdAt));
  }

  async clearSelectedSubreddits(sessionId: string): Promise<void> {
    await db.delete(selectedSubreddits).where(eq(selectedSubreddits.sessionId, sessionId));
  }

  async bulkInsertDiscoveredSubreddits(subreddits: InsertDiscoveredSubreddit[]): Promise<void> {
    if (subreddits.length > 0) {
      await db.insert(discoveredSubreddits).values(subreddits);
    }
  }
}

export const storage = new DatabaseStorage();
