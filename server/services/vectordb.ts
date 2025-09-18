import { openaiService, CUSTOMER_INSIGHTS_SYSTEM_PROMPT } from "./openai";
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

      // Get session info to enhance question with product context
      const session = await storage.getResearchSession(sessionId);
      if (!session) {
        throw new Error(`Session ${sessionId} not found`);
      }

      // Enhance question with product context for better vector search relevance
      const enhancedQuestion = this.enhanceQuestionWithProduct(question, session.product);
      console.log(`Enhanced question: "${enhancedQuestion}"`);

      // Generate embedding for the enhanced question
      console.log("Generating embedding for enhanced question...");
      const questionEmbedding = await openaiService.createEmbedding(enhancedQuestion);
      console.log(
        "Question embedding generated successfully",
        questionEmbedding ? questionEmbedding.length : "null",
      );

      // Use vector search to find relevant comments
      // Calculate accurate context size using actual system prompt + comments length
      const avgCharsPerToken = 3.5; // Average characters per token for English text
      const maxTokens = 200000; // gpt-5-mini context limit, leaving room for response
      const avgCharsPerComment = 250;

      // Estimate how many comments we can fit based on actual lengths
      let currentLength = CUSTOMER_INSIGHTS_SYSTEM_PROMPT.length;
      let maxComments = Math.floor(
        (maxTokens * avgCharsPerToken - currentLength) / avgCharsPerComment,
      );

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
            `Source: ${comment.anchorUrl}\nContent: ${comment.content.slice(0, 10000)}`, // Limit content length to avoid token overflow
        );

        const result = await openaiService.generateAnswer(enhancedQuestion, context);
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

      maxComments = 0;
      for (const comment of vectorMatches) {
        const commentContextLength =
          `Source: ${comment.anchorUrl}\nContent: ${comment.content.slice(0, 10000)}`
            .length;
        const estimatedTokens =
          (currentLength + commentContextLength) / avgCharsPerToken;

        if (estimatedTokens > maxTokens) break;

        currentLength += commentContextLength + 50;
        maxComments++;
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
            `Source: ${comment.anchorUrl}\nContent: ${comment.content.slice(0, 10000)}`, // Limit content length to avoid token overflow
        );

        console.log(
          `Attempt ${attempts}: Generating answer with ${context.length} context items...`,
        );
        console.log(
          `Context size: ${context.join("\n\n---\n\n").length} characters`,
        );

        result = await openaiService.generateAnswer(enhancedQuestion, context);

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

  /**
   * Enhances a user question with product context for better vector search relevance
   */
  private enhanceQuestionWithProduct(question: string, productField: string): string {
    // Parse comma-separated synonyms from the product field
    const productSynonyms = productField.split(',').map(s => s.trim()).filter(s => s.length > 0);
    
    if (productSynonyms.length === 0) {
      console.log(`No product synonyms found, using question as-is`);
      return question;
    }

    const questionLower = question.toLowerCase();
    
    // Check if question already contains any of the product synonyms
    const hasProductContext = productSynonyms.some(synonym => {
      const synonymLower = synonym.toLowerCase();
      
      // Create variations of this synonym to check against
      const synonymVariations = [
        synonymLower,
        synonymLower.replace(/\s+/g, ''),
        synonymLower.replace(/[^a-z0-9]/g, ''),
        ...synonymLower.split(/\s+/).filter(word => word.length > 2), // Only meaningful words
      ];
      
      return synonymVariations.some(variation => {
        if (variation.length < 2) return false; // Skip very short variations
        return questionLower.includes(variation);
      });
    });

    if (hasProductContext) {
      console.log(`Question already contains product context, using as-is`);
      return question;
    }

    // Add product context using the first synonym (primary product name)
    const primaryProductName = productSynonyms[0];
    const enhancedQuestion = `${question} regarding ${primaryProductName}`;
    console.log(`Added product context: "${primaryProductName}" to question (from synonyms: ${productSynonyms.join(', ')})`);
    return enhancedQuestion;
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
