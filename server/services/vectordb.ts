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

    if (commentsWithoutEmbeddings.length === 0) {
      console.log('All comments already have embeddings');
      return;
    }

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
      console.log(`Using vector search for question: "${question}"`);
      
      // Generate embedding for the question
      const questionEmbedding = await openaiService.createEmbedding(question);
      
      // Use vector search to find relevant comments
      // gpt-5-mini has 272K input tokens, so we can use many more matches
      // Estimate ~50 tokens per comment, so we can safely use 200+ comments
      const vectorMatches = await storage.searchCommentsByVector(sessionId, questionEmbedding, 200);
      
      if (vectorMatches.length === 0) {
        // Fallback to all comments if no vector matches found
        const allComments = await storage.getCommentsBySession(sessionId);
        
        if (allComments.length === 0) {
          return {
            answer: "I don't have any customer feedback data to answer this question. Please ensure the crawling process has collected comments for this research session.",
            sources: []
          };
        }
        
        // Use a sample of all comments as fallback
        const sampleComments = allComments.slice(0, 100);
        
        // Prepare context from sample comments
        const context = sampleComments.map(comment => 
          `Source: ${comment.sourceUrl}\nUser: ${comment.username || 'Anonymous'}\nContent: ${comment.content}`
        );
        
        const answer = await openaiService.generateAnswer(question, context);
        
        const sources = sampleComments.slice(0, 10).map(comment => ({
          url: comment.sourceUrl,
          anchorUrl: comment.anchorUrl,
          username: comment.username,
          website: comment.website,
          datePosted: comment.datePosted,
          snippet: comment.content.slice(0, 150) + (comment.content.length > 150 ? '...' : '')
        }));
        
        return { answer, sources };
      }
      
      console.log(`Found ${vectorMatches.length} vector matches for question`);
      
      // Calculate context size and adjust matches to fit within token limit
      // Estimate ~50 tokens per comment context block, target ~10K tokens for safety
      let contextSize = 0;
      const maxContextTokens = 10000; // Conservative estimate to leave room for system prompt
      const avgTokensPerComment = 50;
      const maxComments = Math.floor(maxContextTokens / avgTokensPerComment);
      
      const selectedComments = vectorMatches.slice(0, Math.min(maxComments, vectorMatches.length));
      
      // Prepare context from vector search results
      const context = selectedComments.map(comment => 
        `Source: ${comment.sourceUrl}\nUser: ${comment.username || 'Anonymous'}\nContent: ${comment.content}`
      );
      
      console.log(`Using ${selectedComments.length} comments as context for answer generation`);
      
      // Generate answer using OpenAI
      const answer = await openaiService.generateAnswer(question, context);
      
      // Prepare sources information (limit to top 15 for UI)
      const sources = selectedComments.slice(0, 15).map(comment => ({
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
      throw new Error('Failed to process question with vector search');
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
