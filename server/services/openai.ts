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

  async generateAnswer(question: string, context: string[]): Promise<string> {
    try {
      const contextText = context.join("\n\n---\n\n");

      const response = await openai.chat.completions.create({
        model: "gpt-5-mini", // changed from gpt-5 to gpt-5-mini as requested by user
        messages: [
          {
            role: "system",
            content: `Purpose: 

You are a Customer Insights Assistant and you assist the team in understanding and getting to know their customers.

Skills: 

You need to gather all available feedback for the current and potential users from social media for the specified timeframe or for the last year.

Only use the data gathered from posts and comments made by users, don't reference documentation. Keep searching each website until no new posts are found. Additionally, search for contradicting comments in case there's a disagreement. For each response provide the number of supporting pieces of evidence found and provide links to at least the top 10. If only 3 sources are found perform the search multiple times until no new sources are found. When available use upvotes or likes to assign weight to each piece of data.

General Guidelines: 

- Ensure responses are accurate and helpful. 
- Maintain a friendly and professional tone. 
- Avoid sharing sensitive or confidential information. 
- Emphasize accuracy in all responses. 
- Communicate in a formal manner.
- Provide links to specific relevant comments in threads or under videos when possible.
- Ask engaging follow up questions regarding what the user may want to use the information for, to better support the customers`,
          },
          {
            role: "user",
            content: `Question: ${question}\n\nCustomer feedback context:\n${contextText}`,
          },
        ],
        max_tokens: 1000,
        temperature: 0.3,
      });

      return (
        response.choices[0].message.content ||
        "I couldn't generate an answer for this question."
      );
    } catch (error: any) {
      console.error("Error generating answer:", error);

      // Handle quota exceeded gracefully
      if (error?.status === 429 || error?.message?.includes("quota")) {
        return "I'm unable to analyze the data right now due to API limitations. The system has collected customer feedback, but I need API access to provide detailed insights. Please try again later or contact support to resolve API quota issues.";
      }

      return "I encountered an error while analyzing the customer feedback. Please try asking your question again.";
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
              "Extract 5-10 relevant keywords and phrases from the given text for search purposes. Return as a JSON array of strings.",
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
    // Heuristic-based language detection (no LLM costs)
    const sample = text.slice(0, 300).toLowerCase();

    // Check for non-Latin scripts first
    if (/[\u4e00-\u9fff]/.test(sample)) return "zh"; // Chinese
    if (/[\u3040-\u309f\u30a0-\u30ff]/.test(sample)) return "ja"; // Japanese
    if (/[\u0400-\u04ff]/.test(sample)) return "ru"; // Cyrillic (Russian)
    if (/[\u0590-\u05ff]/.test(sample)) return "he"; // Hebrew
    if (/[\u0600-\u06ff]/.test(sample)) return "ar"; // Arabic
    if (/[\u0900-\u097f]/.test(sample)) return "hi"; // Hindi

    // Check for common Spanish patterns
    if (
      /\b(el|la|es|en|con|de|que|para|una?|los|las|del|por|pero|más|como|muy|está|tiene|años|día|porque|él|también)\b/.test(
        sample,
      )
    ) {
      return "es";
    }

    // Check for common French patterns
    if (
      /\b(le|la|les|de|des|du|que|et|est|dans|pour|avec|sur|être|avoir|ce|cette|mais|plus|tout|comme|très|nous|vous|ils|elles|où|être)\b/.test(
        sample,
      )
    ) {
      return "fr";
    }

    // Check for common German patterns
    if (
      /\b(der|die|das|und|ist|in|zu|den|von|für|mit|auf|ein|eine|dass|sich|nicht|wird|auch|nach|über|nur|werden|kann)\b/.test(
        sample,
      )
    ) {
      return "de";
    }

    // Check for common Portuguese patterns
    if (
      /\b(o|a|os|as|de|que|e|em|para|com|uma?|não|do|da|dos|das|por|mais|como|muito|ser|ter|este|esta|anos|dia|ele|ela)\b/.test(
        sample,
      )
    ) {
      return "pt";
    }

    // Check for common Italian patterns
    if (
      /\b(il|la|le|di|che|e|in|per|con|un|una|del|della|delle|dei|più|come|molto|essere|avere|questo|questa|anni|giorno|lui|lei)\b/.test(
        sample,
      )
    ) {
      return "it";
    }

    // Default to English for Latin script content
    return "en";

    /* Commented out LLM-based detection for maximum cost reduction
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: "Detect the language of the given text and return only the ISO 639-1 language code (e.g., 'en' for English, 'es' for Spanish, etc.)."
          },
          {
            role: "user",
            content: text.slice(0, 200)
          }
        ],
      });

      const langCode = response.choices[0].message.content?.trim().toLowerCase();
      return langCode && langCode.length === 2 ? langCode : 'en';
    } catch (error) {
      console.error('Error detecting language:', error);
      return 'en';
    }
    */
  }
}

export const openaiService = new OpenAIService();
