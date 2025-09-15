import { openaiService } from "./openai";
import { storage } from "../storage";
import type { Comment } from "@shared/schema";

export class VectorDbService {
  async embedComment(comment: Comment): Promise<void> {
    try {
      const embedding = await openaiService.createEmbedding(comment.content);
      await storage.updateCommentEmbedding(comment.id, embedding);
    } catch (error) {
      console.error(`Failed to embed comment ${comment.id}:`, error);
    }
  }

  async embedCommentsForSession(sessionId: string): Promise<void> {
    const comments = await storage.getCommentsBySession(sessionId);
    const commentsWithoutEmbeddings = comments.filter(c => !c.embedding);

    console.log(`Embedding ${commentsWithoutEmbeddings.length} comments for session ${sessionId}`);

    // Process in batches to avoid rate limits
    const batchSize = 10;
    for (let i = 0; i < commentsWithoutEmbeddings.length; i += batchSize) {
      const batch = commentsWithoutEmbeddings.slice(i, i + batchSize);
      
      await Promise.all(
        batch.map(comment => this.embedComment(comment))
      );

      // Rate limiting - wait 1 second between batches
      if (i + batchSize < commentsWithoutEmbeddings.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  async answerQuestion(sessionId: string, question: string): Promise<{ answer: string; sources: any[] }> {
    try {
      // Create embedding for the question
      const questionEmbedding = await openaiService.createEmbedding(question);
      
      // Find similar comments using vector similarity
      const similarComments = await storage.searchCommentsByVector(sessionId, questionEmbedding, 20);
      
      if (similarComments.length === 0) {
        return {
          answer: "I don't have enough relevant customer feedback data to answer this question. Please ensure the crawling process has collected sufficient comments for this research session.",
          sources: []
        };
      }

      // Prepare context from similar comments
      const context = similarComments.map(comment => 
        `Source: ${comment.sourceUrl}\nUser: ${comment.username || 'Anonymous'}\nContent: ${comment.content}`
      );

      // Generate answer using OpenAI
      const answer = await openaiService.generateAnswer(question, context);

      // Prepare sources information
      const sources = similarComments.slice(0, 10).map(comment => ({
        url: comment.sourceUrl,
        anchorUrl: comment.anchorUrl,
        username: comment.username,
        website: comment.website,
        datePosted: comment.datePosted,
        snippet: comment.content.slice(0, 150) + (comment.content.length > 150 ? '...' : '')
      }));

      return { answer, sources };
    } catch (error) {
      console.error('Error answering question:', error);
      throw new Error('Failed to process question with RAG system');
    }
  }

  async getSessionVectorStats(sessionId: string): Promise<{
    totalVectors: number;
    embeddedComments: number;
    pendingEmbeddings: number;
  }> {
    const allComments = await storage.getCommentsBySession(sessionId);
    const embeddedComments = await storage.getCommentsWithEmbeddings(sessionId);

    return {
      totalVectors: embeddedComments.length,
      embeddedComments: embeddedComments.length,
      pendingEmbeddings: allComments.length - embeddedComments.length,
    };
  }
}

export const vectorDbService = new VectorDbService();
