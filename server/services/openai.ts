import OpenAI from "openai";

const openai = new OpenAI({ 
  apiKey: process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY_ENV_VAR || "default_key" 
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
      console.error('Error creating embedding:', error);
      
      // Handle quota exceeded gracefully
      if (error?.status === 429 || error?.message?.includes('quota')) {
        console.warn('OpenAI quota exceeded for embeddings, returning null embedding');
        // Return a zero vector as fallback (1536 dimensions for text-embedding-3-small)
        return new Array(1536).fill(0);
      }
      
      throw new Error('Failed to create embedding');
    }
  }

  async generateAnswer(question: string, context: string[]): Promise<string> {
    try {
      const contextText = context.join('\n\n---\n\n');
      
      const response = await openai.chat.completions.create({
        model: "gpt-5", // the newest OpenAI model is "gpt-5" which was released August 7, 2025. do not change this unless explicitly requested by the user
        messages: [
          {
            role: "system",
            content: `You are a customer insights analyst. Based on the provided customer comments and feedback, answer questions about products and features. 

Instructions:
- Provide detailed, evidence-based answers
- Quote specific customer feedback when relevant
- Organize findings into positive and negative feedback
- Include percentages or proportions when you can estimate them
- Be objective and balanced in your analysis
- If you cannot determine something from the provided context, say so clearly`
          },
          {
            role: "user",
            content: `Question: ${question}\n\nCustomer feedback context:\n${contextText}`
          }
        ],
        max_tokens: 1000,
        temperature: 0.3,
      });

      return response.choices[0].message.content || "I couldn't generate an answer for this question.";
    } catch (error: any) {
      console.error('Error generating answer:', error);
      
      // Handle quota exceeded gracefully  
      if (error?.status === 429 || error?.message?.includes('quota')) {
        return "I'm unable to analyze the data right now due to API limitations. The system has collected customer feedback, but I need API access to provide detailed insights. Please try again later or contact support to resolve API quota issues.";
      }
      
      return "I encountered an error while analyzing the customer feedback. Please try asking your question again.";
    }
  }

  async extractKeywords(text: string): Promise<string[]> {
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-5", // the newest OpenAI model is "gpt-5" which was released August 7, 2025. do not change this unless explicitly requested by the user
        messages: [
          {
            role: "system",
            content: "Extract 5-10 relevant keywords and phrases from the given text for search purposes. Return as a JSON array of strings."
          },
          {
            role: "user",
            content: text
          }
        ],
        response_format: { type: "json_object" },
      });

      const result = JSON.parse(response.choices[0].message.content || '{"keywords": []}');
      return result.keywords || [];
    } catch (error: any) {
      console.error('Error extracting keywords:', error);
      
      // Re-throw quota and rate limit errors so fallback logic can handle them
      if (error?.status === 429 || error?.message?.includes('quota') || error?.message?.includes('rate limit')) {
        throw error;
      }
      
      // For other errors, return empty array
      return [];
    }
  }

  async detectLanguage(text: string): Promise<string> {
    try {
      const response = await openai.chat.completions.create({
        model: "gpt-5", // the newest OpenAI model is "gpt-5" which was released August 7, 2025. do not change this unless explicitly requested by the user
        messages: [
          {
            role: "system",
            content: "Detect the language of the given text and return only the ISO 639-1 language code (e.g., 'en' for English, 'es' for Spanish, etc.)."
          },
          {
            role: "user",
            content: text.slice(0, 200) // Only use first 200 chars for efficiency
          }
        ],
      });

      const langCode = response.choices[0].message.content?.trim().toLowerCase();
      return langCode && langCode.length === 2 ? langCode : 'en';
    } catch (error) {
      console.error('Error detecting language:', error);
      return 'en';
    }
  }
}

export const openaiService = new OpenAIService();
