import OpenAI from "openai";

const openai = new OpenAI({
  apiKey:
    process.env.OPENAI_API_KEY ||
    process.env.OPENAI_API_KEY_ENV_VAR ||
    "default_key",
});

export class OpenAIService {
  async createEmbedding(text: string): Promise<number[]> {
    try {
      const response = await openai.embeddings.create({
        model: "text-embedding-3-small",
        input: text,
      });

      return response.data[0].embedding;
    } catch (error: any) {
      console.error("Error creating embedding:", error);

      // Handle quota exceeded gracefully
      if (error?.status === 429 || error?.message?.includes("quota")) {
        console.warn(
          "OpenAI quota exceeded for embeddings, returning null embedding",
        );
        // Return a zero vector as fallback (1536 dimensions for text-embedding-3-small)
        return new Array(1536).fill(0);
      }

      throw new Error("Failed to create embedding");
    }
  }

  async generateAnswer(question: string, context: string[]): Promise<{ answer: string; finishReason?: string }> {
    try {
      const contextText = context.join("\n\n---\n\n");

      console.log(`OpenAI API call with context length: ${contextText.length} characters`);
      
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini", // Using gpt-4o-mini instead of gpt-5-mini due to token issues
        messages: [
          {
            role: "system",
            content: `You are a Customer Insights Assistant analyzing user feedback from social media.

Analyze the provided customer comments and answer the question based only on this data. Be concise and accurate.`,
          },
          {
            role: "user",
            content: `Question: ${question}\n\nCustomer feedback context:\n${contextText}`,
          },
        ],
        max_completion_tokens: 1000,
      });

      console.log(`OpenAI response received:`, {
        choices: response.choices?.length,
        content: response.choices[0]?.message?.content ? 'present' : 'missing',
        contentLength: response.choices[0]?.message?.content?.length || 0,
        finishReason: response.choices[0]?.finish_reason
      });

      const answer = response.choices[0].message.content;
      const finishReason = response.choices[0].finish_reason;

      if (!answer || answer.trim().length === 0) {
        console.log('OpenAI returned empty content, using fallback message');
        return { answer: "I couldn't generate an answer for this question.", finishReason };
      }

      console.log(`OpenAI answer generated successfully, length: ${answer.length}`);
      return { answer, finishReason };
    } catch (error: any) {
      console.error("Error generating answer:", error);

      // Handle quota exceeded gracefully
      if (error?.status === 429 || error?.message?.includes("quota")) {
        return { answer: "I'm unable to analyze the data right now due to API limitations. The system has collected customer feedback, but I need API access to provide detailed insights. Please try again later or contact support to resolve API quota issues." };
      }

      return { answer: "I encountered an error while analyzing the customer feedback. Please try asking your question again." };
    }
  }

  async extractKeywords(text: string): Promise<string[]> {
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini", // changed from gpt-5 to gpt-4o-mini as requested by user
        messages: [
          {
            role: "system",
            content:
              "Extract 5-10 relevant keywords, phrases and synonyms from the given text for search purposes. Return as a JSON array of strings.",
          },
          {
            role: "user",
            content: text,
          },
        ],
        response_format: { type: "json_object" },
      });

      const result = JSON.parse(
        response.choices[0].message.content || '{"keywords": []}',
      );
      return result.keywords || [];
    } catch (error: any) {
      console.error("Error extracting keywords:", error);

      // Re-throw quota and rate limit errors so fallback logic can handle them
      if (
        error?.status === 429 ||
        error?.message?.includes("quota") ||
        error?.message?.includes("rate limit")
      ) {
        throw error;
      }

      // For other errors, return empty array
      return [];
    }
  }

  async detectLanguage(text: string): Promise<string> {
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content:
              "Detect the language of the given text and return only the ISO 639-1 language code (e.g., 'en' for English, 'es' for Spanish, etc.).",
          },
          {
            role: "user",
            content: text.slice(0, 200),
          },
        ],
      });

      const langCode = response.choices[0].message.content
        ?.trim()
        .toLowerCase();
      return langCode && langCode.length === 2 ? langCode : "en";
    } catch (error) {
      console.error("Error detecting language:", error);
      return "en";
    }
  }
}

export const openaiService = new OpenAIService();
