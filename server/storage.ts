import { 
  researchSessions, 
  comments, 
  questions, 
  crawlQueue,
  crawlCooldowns,
  discoveredSubreddits,
  selectedSubreddits,
  type ResearchSession, 
  type Comment, 
  type Question,
  type CrawlQueue,
  type CrawlCooldown,
  type DiscoveredSubreddit,
  type SelectedSubreddit,
  type InsertResearchSession, 
  type InsertComment, 
  type InsertQuestion,
  type InsertCrawlQueue,
  type InsertCrawlCooldown,
  type InsertDiscoveredSubreddit,
  type InsertSelectedSubreddit
} from "@shared/schema";
import { db } from "./db";
import { eq, desc, and, sql, inArray } from "drizzle-orm";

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
  updateCrawlItemRetry(id: string, nextRetryAt: Date, errorCode: number, errorMessage: string, errorType: string): Promise<void>;
  getCrawlStats(sessionId: string): Promise<{ total: number; processed: number; failed: number }>;
  
  // Crawl Cooldowns
  upsertCrawlCooldown(sessionId: string, website: string, state: string, nextRetryAt?: Date, errorType?: string): Promise<CrawlCooldown>;
  getCrawlCooldown(sessionId: string, website: string): Promise<CrawlCooldown | undefined>;
  getAllCrawlCooldowns(sessionId: string): Promise<CrawlCooldown[]>;
  clearCrawlCooldown(sessionId: string, website: string): Promise<void>;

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

  // Deduplication
  deduplicateRedditComments(sessionId: string): Promise<number>;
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

  async getCommentsWithoutEmbeddings(sessionId: string): Promise<Comment[]> {
    return await db
      .select()
      .from(comments)
      .where(and(eq(comments.sessionId, sessionId), sql`${comments.embedding} IS NULL`));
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
    const now = new Date();
    
    // Get items that are ready to be processed
    const [item] = await db
      .select({
        crawlQueue: crawlQueue,
        cooldown: crawlCooldowns
      })
      .from(crawlQueue)
      .leftJoin(crawlCooldowns, and(
        eq(crawlCooldowns.sessionId, crawlQueue.sessionId),
        sql`${crawlCooldowns.website} = ${crawlQueue.website}`
      ))
      .where(and(
        eq(crawlQueue.sessionId, sessionId),
        eq(crawlQueue.processed, false),
        eq(crawlQueue.failed, false),
        // Check if item is ready for retry (nextRetryAt is null or <= now)
        sql`(${crawlQueue.nextRetryAt} IS NULL OR ${crawlQueue.nextRetryAt} <= ${now})`,
        // Check if website is not in cooldown or cooldown has expired
        sql`(${crawlCooldowns.state} IS NULL OR ${crawlCooldowns.state} = 'idle' OR (${crawlCooldowns.nextRetryAt} IS NOT NULL AND ${crawlCooldowns.nextRetryAt} <= ${now}))`
      ))
      .limit(1);
    
    return item?.crawlQueue || undefined;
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

  async updateCrawlItemRetry(id: string, nextRetryAt: Date, errorCode: number, errorMessage: string, errorType: string): Promise<void> {
    await db
      .update(crawlQueue)
      .set({
        failed: false, // Reset failed flag for retry
        nextRetryAt,
        lastErrorAt: new Date(),
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage,
        lastErrorType: errorType,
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

  async getEmbeddingStats(sessionId: string): Promise<{ total: number; processed: number; failed: number }> {
    const [totalComments] = await db
      .select({
        total: sql<number>`count(*)::int`,
      })
      .from(comments)
      .where(eq(comments.sessionId, sessionId));

    const [embeddedComments] = await db
      .select({
        processed: sql<number>`count(*)::int`,
      })
      .from(comments)
      .where(and(eq(comments.sessionId, sessionId), sql`${comments.embedding} IS NOT NULL`));

    return {
      total: totalComments?.total || 0,
      processed: embeddedComments?.processed || 0,
      failed: 0 // Embeddings don't fail, they just haven't been processed yet
    };
  }

  // Crawl Cooldowns
  async upsertCrawlCooldown(sessionId: string, website: string, state: string, nextRetryAt?: Date, errorType?: string): Promise<CrawlCooldown> {
    // Try to update first
    const [existing] = await db
      .select()
      .from(crawlCooldowns)
      .where(and(
        eq(crawlCooldowns.sessionId, sessionId),
        sql`${crawlCooldowns.website} = ${website}`
      ));

    if (existing) {
      const [updated] = await db
        .update(crawlCooldowns)
        .set({
          state: state as any,
          nextRetryAt,
          lastErrorType: errorType,
          retryCount: state === 'idle' ? 0 : sql`${crawlCooldowns.retryCount} + 1`,
          updatedAt: new Date()
        })
        .where(eq(crawlCooldowns.id, existing.id))
        .returning();
      return updated;
    } else {
      const [created] = await db
        .insert(crawlCooldowns)
        .values({
          sessionId,
          website: website as any,
          state: state as any,
          nextRetryAt,
          retryCount: state === 'idle' ? 0 : 1,
          lastErrorType: errorType
        })
        .returning();
      return created;
    }
  }

  async getCrawlCooldown(sessionId: string, website: string): Promise<CrawlCooldown | undefined> {
    const [cooldown] = await db
      .select()
      .from(crawlCooldowns)
      .where(and(
        eq(crawlCooldowns.sessionId, sessionId),
        sql`${crawlCooldowns.website} = ${website}`
      ));
    return cooldown || undefined;
  }

  async getAllCrawlCooldowns(sessionId: string): Promise<CrawlCooldown[]> {
    return await db
      .select()
      .from(crawlCooldowns)
      .where(eq(crawlCooldowns.sessionId, sessionId));
  }

  async clearCrawlCooldown(sessionId: string, website: string): Promise<void> {
    await db
      .update(crawlCooldowns)
      .set({
        state: 'idle',
        nextRetryAt: null,
        lastErrorType: null,
        updatedAt: new Date()
      })
      .where(and(
        eq(crawlCooldowns.sessionId, sessionId),
        sql`${crawlCooldowns.website} = ${website}`
      ));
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
        website: sql<string>`CASE 
          WHEN ${comments.website} = 'custom' THEN ${comments.sourceUrl}::text
          ELSE ${comments.website}::text
        END`,
        count: sql<number>`count(*)::int`,
      })
      .from(comments)
      .where(eq(comments.sessionId, sessionId))
      .groupBy(sql`CASE 
        WHEN ${comments.website} = 'custom' THEN ${comments.sourceUrl}::text
        ELSE ${comments.website}::text
      END`);
    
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

  // Deduplication
  async deduplicateRedditComments(sessionId: string): Promise<number> {
    try {
      // First, find all Reddit comments that have anchor_url values and are duplicates
      const duplicateComments = await db
        .select({
          id: comments.id,
          anchorUrl: comments.anchorUrl,
          dateRetrieved: comments.dateRetrieved,
        })
        .from(comments)
        .where(and(
          eq(comments.sessionId, sessionId),
          eq(comments.website, 'reddit'),
          sql`${comments.anchorUrl} IS NOT NULL AND ${comments.anchorUrl} != ''`
        ))
        .orderBy(comments.anchorUrl, comments.dateRetrieved);

      if (duplicateComments.length === 0) {
        console.log(`No Reddit comments with anchor_url found for session ${sessionId}`);
        return 0;
      }

      // Group comments by anchor_url and identify duplicates to remove
      const anchorUrlGroups = new Map<string, Array<{ id: string; anchorUrl: string | null; dateRetrieved: Date; }>>();
      
      for (const comment of duplicateComments) {
        if (!comment.anchorUrl) continue;
        
        if (!anchorUrlGroups.has(comment.anchorUrl)) {
          anchorUrlGroups.set(comment.anchorUrl, []);
        }
        anchorUrlGroups.get(comment.anchorUrl)!.push(comment);
      }

      // Collect IDs of duplicate comments to delete (keep the first one in each group)
      const duplicateIdsToDelete: string[] = [];
      
      for (const [anchorUrl, commentGroup] of Array.from(anchorUrlGroups.entries())) {
        if (commentGroup.length > 1) {
          // Sort by dateRetrieved to ensure we keep the earliest one
          commentGroup.sort((a: { dateRetrieved: Date }, b: { dateRetrieved: Date }) => 
            new Date(a.dateRetrieved).getTime() - new Date(b.dateRetrieved).getTime()
          );
          
          // Add all except the first one to deletion list
          for (let i = 1; i < commentGroup.length; i++) {
            duplicateIdsToDelete.push(commentGroup[i].id);
          }
          
          console.log(`Found ${commentGroup.length} duplicate comments for anchor_url: ${anchorUrl}, will remove ${commentGroup.length - 1}`);
        }
      }

      if (duplicateIdsToDelete.length === 0) {
        console.log(`No duplicate Reddit comments found for session ${sessionId}`);
        return 0;
      }

      // Delete duplicate comments in batches to avoid potential query size limits
      const batchSize = 100;
      let totalDeleted = 0;
      
      for (let i = 0; i < duplicateIdsToDelete.length; i += batchSize) {
        const batch = duplicateIdsToDelete.slice(i, i + batchSize);
        const deleteResult = await db
          .delete(comments)
          .where(inArray(comments.id, batch));
        
        totalDeleted += batch.length;
      }

      console.log(`Successfully deduplicated ${totalDeleted} Reddit comments for session ${sessionId}`);
      return totalDeleted;

    } catch (error) {
      console.error(`Error deduplicating Reddit comments for session ${sessionId}:`, error);
      throw new Error(`Failed to deduplicate Reddit comments: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export const storage = new DatabaseStorage();
