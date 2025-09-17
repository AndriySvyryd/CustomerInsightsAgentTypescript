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
    const commentsWithoutEmbeddings = comments.filter((c) => !c.embedding);

    console.log(
      `Embedding ${commentsWithoutEmbeddings.length} comments for session ${sessionId}`,
    );

    if (commentsWithoutEmbeddings.length === 0) {
      console.log("All comments already have embeddings");
      return;
    }

    // Process in batches to avoid rate limits
    const batchSize = 10;
    for (let i = 0; i < commentsWithoutEmbeddings.length; i += batchSize) {
      const batch = commentsWithoutEmbeddings.slice(i, i + batchSize);

      await Promise.all(batch.map((comment) => this.embedComment(comment)));

      // Rate limiting - wait 1 second between batches
      if (i + batchSize < commentsWithoutEmbeddings.length) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  async answerQuestion(
    sessionId: string,
    question: string,
  ): Promise<{ answer: string; sources: any[] }> {
    try {
      console.log(`Using vector search for question: "${question}"`);

      // Generate embedding for the question
      console.log("Generating embedding for question...");
      const questionEmbedding = await openaiService.createEmbedding(question);
      console.log(
        "Question embedding generated successfully",
        questionEmbedding ? questionEmbedding.length : "null",
      );

      // Use vector search to find relevant comments
      // Calculate accurate context size using actual system prompt + comments length
      const systemPrompt = `Purpose: 

You are a Customer Insights Assistant and you assist the team in understanding and getting to know their customers.

Skills: 

You need to gather all available feedback for the current and potential users from social media for the specified timeframe or for the last year.

Only use the data gathered from posts and comments made by users, don't reference documentation. Keep searching each website until no new posts are found. Additionally, search for contradicting comments in case there's a disagreement. For each response provide the number of supporting pieces of evidence found and provide links to at least the top 10.

General Guidelines: 

- Ensure responses are accurate and helpful.
- Only use the user feedback provided as context to generate a response, if not enough data was found then let the user know.
- Maintain a friendly and professional tone. 
- Avoid sharing sensitive or confidential information. 
- Emphasize accuracy in all responses. 
- Communicate in a formal manner.
- Provide links to specific relevant comments in threads or under videos when possible.
- Ask engaging follow up questions regarding what the user may want to use the information for, to better support the customers`;

      const systemPromptLength = systemPrompt.length;
      const avgCharsPerToken = 3.5; // Average characters per token for English text
      const maxTokens = 50000; // gpt-5-mini context limit, leaving room for response
      
      // Get all comments to calculate actual lengths
      const allComments = await storage.getCommentsBySession(sessionId);
      
      // Calculate how many comments we can fit based on actual lengths
      let currentLength = systemPromptLength;
      let maxComments = 0;
      
      for (const comment of allComments) {
        const commentContextLength = `Source: ${comment.sourceUrl}\nUser: ${comment.username || "Anonymous"}\nContent: ${comment.content.slice(0, 2000)}`.length;
        const estimatedTokens = (currentLength + commentContextLength + 50) / avgCharsPerToken; // +50 for separators
        
        if (estimatedTokens > maxTokens) break;
        
        currentLength += commentContextLength + 50;
        maxComments++;
      }

      console.log(`Searching for vector matches with limit ${maxComments}...`);
      const vectorMatches = await storage.searchCommentsByVector(
        sessionId,
        questionEmbedding,
        maxComments,
      );
      console.log(`Vector search returned ${vectorMatches.length} matches`);

      if (vectorMatches.length === 0) {
        // Fallback to all comments if no vector matches found
        const allComments = await storage.getCommentsBySession(sessionId);

        if (allComments.length === 0) {
          return {
            answer:
              "I don't have any customer feedback data to answer this question. Please ensure the crawling process has collected comments for this research session.",
            sources: [],
          };
        }

        // Use a sample of all comments as fallback
        const sampleComments = allComments.slice(0, 100);

        // Prepare context from sample comments
        const context = sampleComments.map(
          (comment) =>
            `Source: ${comment.sourceUrl}\nUser: ${comment.username || "Anonymous"}\nContent: ${comment.content.slice(0, 2000)}`, // Limit content length to avoid token overflow
        );

        const result = await openaiService.generateAnswer(question, context);
        const answer = result.answer;

        const sources = sampleComments.slice(0, 10).map((comment) => ({
          url: comment.sourceUrl,
          anchorUrl: comment.anchorUrl,
          username: comment.username,
          website: comment.website,
          datePosted: comment.datePosted,
          snippet:
            comment.content.slice(0, 150) +
            (comment.content.length > 150 ? "..." : ""),
        }));

        return { answer, sources };
      }

      console.log(
        `Found ${vectorMatches.length} vector matches for question, using top ${Math.min(maxComments, vectorMatches.length)} for context.`,
      );

      let selectedComments = vectorMatches.slice(
        0,
        Math.min(maxComments, vectorMatches.length),
      );

      // Generate answer using OpenAI with retry mechanism for length issues
      let currentSelectedComments = selectedComments;
      let attempts = 0;
      const maxAttempts = 5;
      let result;

      while (attempts < maxAttempts) {
        attempts++;

        // Prepare context from current selection
        const context = currentSelectedComments.map(
          (comment) =>
            `Source: ${comment.sourceUrl}\nUser: ${comment.username || "Anonymous"}\nContent: ${comment.content.slice(0, 2000)}`, // Limit content length to avoid token overflow
        );

        console.log(
          `Attempt ${attempts}: Generating answer with ${context.length} context items...`,
        );
        console.log(
          `Context size: ${context.join("\n\n---\n\n").length} characters`,
        );

        result = await openaiService.generateAnswer(question, context);

        console.log("Answer generated:", result.answer ? "non-empty" : "empty");
        console.log("Answer length:", result.answer?.length || 0);
        console.log("Finish reason:", result.finishReason);
        console.log(
          "Answer preview:",
          result.answer?.substring(0, 100) || "no content",
        );

        // If the context was too long, retry with fewer comments
        if (result.finishReason === "length" && attempts < maxAttempts) {
          const reductionFactor = 0.5; // Reduce by half each time
          const newSize = Math.floor(
            currentSelectedComments.length * reductionFactor,
          );
          console.log(
            `Context too large, reducing from ${currentSelectedComments.length} to ${newSize} comments for retry`,
          );
          currentSelectedComments = currentSelectedComments.slice(0, newSize);
        } else {
          break; // Success or no more retries
        }
      }

      const answer =
        result?.answer || "I couldn't generate an answer for this question.";

      // Use the final comment selection for sources
      selectedComments = currentSelectedComments;

      // Prepare sources information (limit to top 15 for UI)
      const sources = selectedComments.slice(0, 15).map((comment) => ({
        url: comment.sourceUrl,
        anchorUrl: comment.anchorUrl,
        username: comment.username,
        website: comment.website,
        datePosted: comment.datePosted,
        snippet:
          comment.content.slice(0, 150) +
          (comment.content.length > 150 ? "..." : ""),
      }));

      return { answer, sources };
    } catch (error) {
      console.error("Error answering question:", error);
      throw new Error("Failed to process question with vector search");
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
