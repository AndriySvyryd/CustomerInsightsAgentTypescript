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
    // COST OPTIMIZATION: Embeddings are disabled to reduce OpenAI API costs
    // The semantic search functionality will be disabled, but basic text search can still work
    console.log(`[COST OPTIMIZATION] Skipping embedding generation for session ${sessionId} to reduce OpenAI costs`);
    console.log(`Embeddings are disabled. Vector search functionality will not be available.`);
    
    // If embeddings need to be re-enabled in the future, uncomment the code below:
    /*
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
    */
  }

  async answerQuestion(sessionId: string, question: string): Promise<{ answer: string; sources: any[] }> {
    try {
      console.log(`[COST OPTIMIZATION] Vector search disabled - using simple text-based fallback for question: "${question}"`);
      
      // COST OPTIMIZATION: Skip expensive embedding generation and vector search
      // Instead, use simple text search as a fallback
      const allComments = await storage.getCommentsBySession(sessionId);
      
      if (allComments.length === 0) {
        return {
          answer: "I don't have any customer feedback data to answer this question. Please ensure the crawling process has collected comments for this research session.",
          sources: []
        };
      }

      // Simple keyword-based filtering as fallback
      const questionKeywords = question.toLowerCase().split(/\s+/).filter(word => word.length > 3);
      const relevantComments = allComments.filter(comment => {
        const commentText = comment.content.toLowerCase();
        return questionKeywords.some(keyword => commentText.includes(keyword));
      });

      // If no keyword matches found, use random sample of comments
      const commentsToUse = relevantComments.length > 0 ? relevantComments : allComments;
      const sampleComments = commentsToUse.slice(0, 20);

      // Prepare context from sample comments
      const context = sampleComments.map(comment => 
        `Source: ${comment.sourceUrl}\nUser: ${comment.username || 'Anonymous'}\nContent: ${comment.content}`
      );

      // Generate answer using OpenAI (this is still needed for final answer generation)
      const answer = await openaiService.generateAnswer(question, context);

      // Prepare sources information
      const sources = sampleComments.slice(0, 10).map(comment => ({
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
      throw new Error('Failed to process question with fallback system');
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
