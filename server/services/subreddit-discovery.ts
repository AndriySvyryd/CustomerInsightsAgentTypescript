import type { InsertDiscoveredSubreddit } from "@shared/schema";

export interface SubredditInfo {
  name: string;
  displayName: string;
  title: string;
  description: string;
  subscribers: number;
  relevanceScore: number;
}

export class SubredditDiscoveryService {
  private readonly USER_AGENT = 'Mozilla/5.0 (compatible; ResearchBot/1.0)';
  private readonly RATE_LIMIT_DELAY = 2000; // 2 seconds between requests

  async discoverSubreddits(product: string, sessionId: string): Promise<SubredditInfo[]> {
    try {
      // Extract keywords from product name for better search
      const keywords = this.extractKeywords(product);
      const discoveredSubreddits = new Map<string, SubredditInfo>();

      // Search using different strategies
      for (const keyword of keywords) {
        try {
          const results = await this.searchSubredditsByKeyword(keyword);
          
          for (const subreddit of results) {
            const key = subreddit.name.toLowerCase();
            if (!discoveredSubreddits.has(key)) {
              // Calculate relevance based on keyword match and subscriber count
              const relevance = this.calculateRelevance(subreddit, product, keywords);
              discoveredSubreddits.set(key, {
                ...subreddit,
                relevanceScore: relevance
              });
            }
          }

          // Add delay to respect rate limits
          await this.delay(this.RATE_LIMIT_DELAY);
        } catch (error) {
          console.warn(`Error searching for keyword "${keyword}":`, error instanceof Error ? error.message : String(error));
        }
      }

      // Convert to array and sort by relevance
      const sortedSubreddits = Array.from(discoveredSubreddits.values())
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, 20); // Limit to top 20 most relevant

      return sortedSubreddits;
    } catch (error) {
      console.error('Error discovering subreddits:', error);
      // Return fallback suggestions based on common patterns
      return this.getFallbackSubreddits(product);
    }
  }

  private extractKeywords(product: string): string[] {
    console.log('🔤 Using cost-optimized text-based keyword extraction for subreddit discovery');
    
    // Enhanced stop words including more comprehensive list
    const stopWords = new Set([
      'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
      'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
      'will', 'would', 'could', 'should', 'may', 'might', 'can', 'do', 'does', 'did',
      'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she', 'it', 'we', 'they',
      'my', 'your', 'his', 'her', 'its', 'our', 'their', 'me', 'him', 'us', 'them'
    ]);

    const productLower = product.toLowerCase();
    
    // Extract base words and filter stop words
    const baseWords = productLower
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 2 && !stopWords.has(word));

    // Start with the full product name and base words
    const keywords = new Set([product, ...baseWords]);

    // Industry-specific keyword patterns and mappings
    const industryPatterns = {
      // Programming/Development
      programming: ['code', 'coding', 'development', 'dev', 'programming', 'software', 'developer'],
      web: ['web', 'website', 'frontend', 'backend', 'fullstack', 'html', 'css', 'javascript'],
      mobile: ['mobile', 'app', 'ios', 'android', 'smartphone', 'tablet'],
      database: ['database', 'db', 'sql', 'nosql', 'data', 'storage'],
      ai: ['ai', 'artificial', 'intelligence', 'machine', 'learning', 'neural', 'deep'],
      
      // Technology categories
      cloud: ['cloud', 'aws', 'azure', 'google', 'serverless', 'kubernetes'],
      security: ['security', 'encryption', 'auth', 'authentication', 'cybersecurity'],
      gaming: ['game', 'gaming', 'unity', 'unreal', 'steam', 'console'],
      
      // Product categories
      saas: ['saas', 'service', 'platform', 'solution', 'business'],
      ecommerce: ['ecommerce', 'shop', 'store', 'marketplace', 'commerce', 'retail'],
      social: ['social', 'network', 'community', 'chat', 'messaging'],
      productivity: ['productivity', 'tool', 'utility', 'workflow', 'automation']
    };

    // Add relevant industry terms based on product content
    for (const [category, terms] of Object.entries(industryPatterns)) {
      for (const term of terms) {
        if (productLower.includes(term)) {
          // Add the specific term and related category terms
          keywords.add(term);
          // Add a few related terms from the same category
          terms.slice(0, 3).forEach(relatedTerm => keywords.add(relatedTerm));
          break; // Only add once per category to avoid duplication
        }
      }
    }

    // Extract compound phrases (2-3 word combinations)
    const words = baseWords;
    for (let i = 0; i < words.length - 1; i++) {
      const phrase = words.slice(i, i + 2).join(' ');
      if (phrase.length > 5) { // Only meaningful phrases
        keywords.add(phrase);
      }
      
      // 3-word phrases for very specific products
      if (i < words.length - 2) {
        const longPhrase = words.slice(i, i + 3).join(' ');
        if (longPhrase.length > 8 && longPhrase.length < 25) {
          keywords.add(longPhrase);
        }
      }
    }

    // Technology brand and framework detection
    const techBrands = [
      'react', 'angular', 'vue', 'node', 'python', 'java', 'javascript', 'typescript',
      'docker', 'kubernetes', 'aws', 'azure', 'firebase', 'mongodb', 'postgresql',
      'stripe', 'paypal', 'oauth', 'api', 'rest', 'graphql', 'git', 'github',
      'linux', 'windows', 'mac', 'ios', 'android', 'swift', 'kotlin', 'flutter',
      'tensorflow', 'pytorch', 'opencv', 'pandas', 'numpy', 'scikit'
    ];

    techBrands.forEach(brand => {
      if (productLower.includes(brand)) {
        keywords.add(brand);
      }
    });

    // Add version-related terms if product seems to be versioned
    if (/\d+(\.\d+)*/.test(product)) {
      keywords.add('version');
      keywords.add('update');
      keywords.add('release');
    }

    // Add category-specific suffixes and prefixes
    const categoryTerms = ['app', 'tool', 'software', 'platform', 'service', 'api', 'framework', 'library', 'plugin', 'extension'];
    categoryTerms.forEach(term => {
      if (productLower.includes(term)) {
        keywords.add(term);
      }
    });

    // Convert back to array and prioritize
    let keywordArray = Array.from(keywords);
    
    // Prioritize keywords by relevance (longer/more specific terms first, then shorter)
    keywordArray.sort((a, b) => {
      // Product name gets highest priority
      if (a === product) return -1;
      if (b === product) return 1;
      
      // Multi-word phrases get higher priority than single words
      const aWords = a.split(' ').length;
      const bWords = b.split(' ').length;
      if (aWords !== bWords) return bWords - aWords;
      
      // Longer words generally more specific
      return b.length - a.length;
    });

    // Limit to top 12 keywords for better search coverage while avoiding rate limits
    const finalKeywords = keywordArray.slice(0, 12);
    
    console.log(`🎯 Extracted ${finalKeywords.length} keywords for "${product}":`, finalKeywords.slice(0, 5).join(', ') + '...');
    
    return finalKeywords;
  }

  private async searchSubredditsByKeyword(keyword: string): Promise<SubredditInfo[]> {
    try {
      // Try Reddit's search API first with better headers
      const searchUrl = `https://www.reddit.com/subreddits/search.json?q=${encodeURIComponent(keyword)}&type=sr&limit=10&sort=relevance`;
      
      const response = await fetch(searchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; ResearchBot/1.0; +https://example.com/bot)',
          'Accept': 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cache-Control': 'no-cache',
        },
      });

      if (response.ok) {
        const data = await response.json();
        const subreddits: SubredditInfo[] = [];

        if (data.data && data.data.children) {
          for (const child of data.data.children) {
            const sub = child.data;
            
            // Filter out NSFW, quarantined, or private subreddits
            if (sub.over18 || sub.quarantine || sub.subreddit_type === 'private') {
              continue;
            }

            subreddits.push({
              name: sub.display_name,
              displayName: sub.display_name_prefixed,
              title: sub.title || '',
              description: sub.public_description || '',
              subscribers: sub.subscribers || 0,
              relevanceScore: 0 // Will be calculated later
            });
          }
        }

        return subreddits;
      } else {
        if (response.status === 403) {
          console.warn(`Reddit API access denied (HTTP 403) for keyword "${keyword}". This may be due to rate limiting or authentication requirements. Using fallback subreddits.`);
        } else {
          console.warn(`Reddit API returned ${response.status} for keyword "${keyword}", using fallback`);
        }
        return this.getFallbackSubredditsByKeyword(keyword);
      }
    } catch (error) {
      console.warn(`Error searching subreddits for "${keyword}":`, error instanceof Error ? error.message : String(error));
      // Use keyword-based fallback when API fails
      return this.getFallbackSubredditsByKeyword(keyword);
    }
  }

  private getFallbackSubredditsByKeyword(keyword: string): SubredditInfo[] {
    // Create comprehensive keyword-based fallback mapping
    const fallbackMap: { [key: string]: SubredditInfo[] } = {
      // Programming and Development
      'programming': [
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 100 },
        { name: 'learnprogramming', displayName: 'r/learnprogramming', title: 'Learn Programming', description: 'Learning to program', subscribers: 3200000, relevanceScore: 85 },
        { name: 'webdev', displayName: 'r/webdev', title: 'Web Development', description: 'Web development discussions', subscribers: 800000, relevanceScore: 80 }
      ],
      'javascript': [
        { name: 'javascript', displayName: 'r/javascript', title: 'JavaScript', description: 'JavaScript programming language', subscribers: 2100000, relevanceScore: 100 },
        { name: 'webdev', displayName: 'r/webdev', title: 'Web Development', description: 'Web development discussions', subscribers: 800000, relevanceScore: 85 },
        { name: 'node', displayName: 'r/node', title: 'Node.js', description: 'Node.js discussions', subscribers: 180000, relevanceScore: 80 }
      ],
      'python': [
        { name: 'Python', displayName: 'r/Python', title: 'Python', description: 'Python programming language', subscribers: 1200000, relevanceScore: 100 },
        { name: 'learnpython', displayName: 'r/learnpython', title: 'Learn Python', description: 'Learning Python programming', subscribers: 400000, relevanceScore: 85 },
        { name: 'MachineLearning', displayName: 'r/MachineLearning', title: 'Machine Learning', description: 'Machine learning discussions', subscribers: 2800000, relevanceScore: 70 }
      ],
      'react': [
        { name: 'reactjs', displayName: 'r/reactjs', title: 'React.js', description: 'React JavaScript library', subscribers: 350000, relevanceScore: 100 },
        { name: 'javascript', displayName: 'r/javascript', title: 'JavaScript', description: 'JavaScript programming language', subscribers: 2100000, relevanceScore: 80 },
        { name: 'webdev', displayName: 'r/webdev', title: 'Web Development', description: 'Web development discussions', subscribers: 800000, relevanceScore: 75 }
      ],
      'csharp': [
        { name: 'csharp', displayName: 'r/csharp', title: 'C#', description: 'C# programming language', subscribers: 180000, relevanceScore: 100 },
        { name: 'dotnet', displayName: 'r/dotnet', title: '.NET', description: '.NET framework discussions', subscribers: 120000, relevanceScore: 90 },
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 60 }
      ],
      'dotnet': [
        { name: 'dotnet', displayName: 'r/dotnet', title: '.NET', description: '.NET framework discussions', subscribers: 120000, relevanceScore: 100 },
        { name: 'csharp', displayName: 'r/csharp', title: 'C#', description: 'C# programming language', subscribers: 180000, relevanceScore: 85 },
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 60 }
      ],
      'core': [
        { name: 'dotnet', displayName: 'r/dotnet', title: '.NET', description: '.NET framework discussions', subscribers: 120000, relevanceScore: 90 },
        { name: 'csharp', displayName: 'r/csharp', title: 'C#', description: 'C# programming language', subscribers: 180000, relevanceScore: 85 },
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 70 }
      ],
      'entity': [
        { name: 'dotnet', displayName: 'r/dotnet', title: '.NET', description: '.NET framework discussions', subscribers: 120000, relevanceScore: 90 },
        { name: 'database', displayName: 'r/Database', title: 'Database', description: 'Database discussions', subscribers: 95000, relevanceScore: 85 },
        { name: 'csharp', displayName: 'r/csharp', title: 'C#', description: 'C# programming language', subscribers: 180000, relevanceScore: 80 }
      ],
      'framework': [
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 80 },
        { name: 'webdev', displayName: 'r/webdev', title: 'Web Development', description: 'Web development discussions', subscribers: 800000, relevanceScore: 75 },
        { name: 'dotnet', displayName: 'r/dotnet', title: '.NET', description: '.NET framework discussions', subscribers: 120000, relevanceScore: 70 }
      ],
      'database': [
        { name: 'Database', displayName: 'r/Database', title: 'Database', description: 'Database discussions', subscribers: 95000, relevanceScore: 100 },
        { name: 'SQL', displayName: 'r/SQL', title: 'SQL', description: 'SQL database language', subscribers: 85000, relevanceScore: 90 },
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 60 }
      ],
      'machine': [
        { name: 'MachineLearning', displayName: 'r/MachineLearning', title: 'Machine Learning', description: 'Machine learning discussions', subscribers: 2800000, relevanceScore: 100 },
        { name: 'artificial', displayName: 'r/artificial', title: 'Artificial Intelligence', description: 'AI discussions', subscribers: 180000, relevanceScore: 85 },
        { name: 'datascience', displayName: 'r/datascience', title: 'Data Science', description: 'Data science discussions', subscribers: 450000, relevanceScore: 80 }
      ],
      'learning': [
        { name: 'MachineLearning', displayName: 'r/MachineLearning', title: 'Machine Learning', description: 'Machine learning discussions', subscribers: 2800000, relevanceScore: 95 },
        { name: 'learnprogramming', displayName: 'r/learnprogramming', title: 'Learn Programming', description: 'Learning to program', subscribers: 3200000, relevanceScore: 90 },
        { name: 'datascience', displayName: 'r/datascience', title: 'Data Science', description: 'Data science discussions', subscribers: 450000, relevanceScore: 80 }
      ],
      // Technology and gadgets
      'sony': [
        { name: 'sony', displayName: 'r/sony', title: 'Sony Products', description: 'Discussion about Sony products', subscribers: 50000, relevanceScore: 90 },
        { name: 'headphones', displayName: 'r/headphones', title: 'Headphones', description: 'All about headphones', subscribers: 800000, relevanceScore: 80 }
      ],
      'headphones': [
        { name: 'headphones', displayName: 'r/headphones', title: 'Headphones', description: 'All about headphones', subscribers: 800000, relevanceScore: 100 },
        { name: 'audiophile', displayName: 'r/audiophile', title: 'Audiophile', description: 'High-end audio discussion', subscribers: 500000, relevanceScore: 85 },
        { name: 'BuyItForLife', displayName: 'r/BuyItForLife', title: 'Buy It For Life', description: 'Durable products', subscribers: 900000, relevanceScore: 60 }
      ],
      'iphone': [
        { name: 'iphone', displayName: 'r/iphone', title: 'iPhone', description: 'iPhone discussion', subscribers: 2000000, relevanceScore: 100 },
        { name: 'apple', displayName: 'r/apple', title: 'Apple', description: 'Apple products', subscribers: 1500000, relevanceScore: 85 },
        { name: 'ios', displayName: 'r/ios', title: 'iOS', description: 'iOS discussion', subscribers: 800000, relevanceScore: 80 }
      ],
      'apple': [
        { name: 'apple', displayName: 'r/apple', title: 'Apple', description: 'Apple products', subscribers: 1500000, relevanceScore: 100 },
        { name: 'iphone', displayName: 'r/iphone', title: 'iPhone', description: 'iPhone discussion', subscribers: 2000000, relevanceScore: 90 },
        { name: 'mac', displayName: 'r/mac', title: 'Mac', description: 'Mac computers', subscribers: 600000, relevanceScore: 80 }
      ],
      'gaming': [
        { name: 'gaming', displayName: 'r/gaming', title: 'Gaming', description: 'General gaming discussion', subscribers: 30000000, relevanceScore: 100 },
        { name: 'games', displayName: 'r/games', title: 'Games', description: 'Video game news and discussion', subscribers: 2500000, relevanceScore: 90 }
      ],
      'nintendo': [
        { name: 'nintendo', displayName: 'r/nintendo', title: 'Nintendo', description: 'Nintendo gaming', subscribers: 1800000, relevanceScore: 100 },
        { name: 'NintendoSwitch', displayName: 'r/NintendoSwitch', title: 'Nintendo Switch', description: 'Nintendo Switch discussion', subscribers: 1500000, relevanceScore: 95 },
        { name: 'gaming', displayName: 'r/gaming', title: 'Gaming', description: 'General gaming discussion', subscribers: 30000000, relevanceScore: 70 }
      ],
      'switch': [
        { name: 'NintendoSwitch', displayName: 'r/NintendoSwitch', title: 'Nintendo Switch', description: 'Nintendo Switch discussion', subscribers: 1500000, relevanceScore: 100 },
        { name: 'nintendo', displayName: 'r/nintendo', title: 'Nintendo', description: 'Nintendo gaming', subscribers: 1800000, relevanceScore: 85 }
      ]
    };

    const keywordLower = keyword.toLowerCase();
    
    // Check for exact matches first
    if (fallbackMap[keywordLower]) {
      return fallbackMap[keywordLower];
    }

    // Split keyword into individual words for better matching
    const keywordWords = keywordLower.split(/\s+/).filter(word => word.length > 2);
    
    // Check for partial matches with scoring
    const results = new Map<string, SubredditInfo>();
    
    // First pass: exact word matches
    for (const word of keywordWords) {
      if (fallbackMap[word]) {
        for (const subreddit of fallbackMap[word]) {
          const key = subreddit.name.toLowerCase();
          if (!results.has(key)) {
            results.set(key, { ...subreddit, relevanceScore: subreddit.relevanceScore * 1.0 });
          }
        }
      }
    }
    
    // Second pass: partial matches
    for (const [key, subreddits] of Object.entries(fallbackMap)) {
      // Check if any word in the keyword matches the map key
      const hasWordMatch = keywordWords.some(word => 
        word.includes(key) || key.includes(word)
      );
      
      if (hasWordMatch) {
        for (const subreddit of subreddits) {
          const resultKey = subreddit.name.toLowerCase();
          if (!results.has(resultKey)) {
            results.set(resultKey, { ...subreddit, relevanceScore: subreddit.relevanceScore * 0.8 });
          }
        }
      }
    }

    // If no matches, return general tech subreddits based on context clues
    if (results.size === 0) {
      return [
        { name: 'programming', displayName: 'r/programming', title: 'Programming', description: 'Computer programming discussions', subscribers: 4500000, relevanceScore: 50 },
        { name: 'technology', displayName: 'r/technology', title: 'Technology', description: 'Technology news and discussion', subscribers: 12000000, relevanceScore: 45 },
        { name: 'webdev', displayName: 'r/webdev', title: 'Web Development', description: 'Web development discussions', subscribers: 800000, relevanceScore: 40 }
      ];
    }

    // Return sorted results
    return Array.from(results.values())
      .sort((a, b) => b.relevanceScore - a.relevanceScore)
      .slice(0, 10); // Limit to prevent too many results
  }

  private calculateRelevance(subreddit: SubredditInfo, product: string, keywords: string[]): number {
    let score = 0;
    const productLower = product.toLowerCase();
    const titleLower = subreddit.title.toLowerCase();
    const descLower = subreddit.description.toLowerCase();
    const nameLower = subreddit.name.toLowerCase();

    // Exact product match in name gets highest score
    if (nameLower.includes(productLower)) {
      score += 100;
    }

    // Product match in title or description
    if (titleLower.includes(productLower) || descLower.includes(productLower)) {
      score += 50;
    }

    // Keyword matches in name, title, or description
    for (const keyword of keywords) {
      const keywordLower = keyword.toLowerCase();
      if (nameLower.includes(keywordLower)) {
        score += 20;
      }
      if (titleLower.includes(keywordLower)) {
        score += 15;
      }
      if (descLower.includes(keywordLower)) {
        score += 10;
      }
    }

    // Boost for active subreddits (more subscribers)
    if (subreddit.subscribers > 100000) {
      score += 25;
    } else if (subreddit.subscribers > 10000) {
      score += 15;
    } else if (subreddit.subscribers > 1000) {
      score += 5;
    }

    // Penalty for very small or very large subreddits
    if (subreddit.subscribers < 500) {
      score -= 10;
    }
    if (subreddit.subscribers > 10000000) {
      score -= 20; // Too generic
    }

    return Math.max(0, score);
  }

  private getFallbackSubreddits(product: string): SubredditInfo[] {
    // Provide some sensible fallbacks based on common product categories
    const productLower = product.toLowerCase();
    const fallbacks: SubredditInfo[] = [];

    // Tech-related fallbacks
    if (productLower.includes('app') || productLower.includes('software')) {
      fallbacks.push(
        { name: 'apps', displayName: 'r/apps', title: 'Apps', description: 'Mobile and desktop applications', subscribers: 50000, relevanceScore: 30 },
        { name: 'software', displayName: 'r/software', title: 'Software', description: 'Software discussions', subscribers: 100000, relevanceScore: 25 }
      );
    }

    // Phone-related fallbacks
    if (productLower.includes('iphone') || productLower.includes('ios')) {
      fallbacks.push(
        { name: 'iphone', displayName: 'r/iphone', title: 'iPhone', description: 'iPhone discussions', subscribers: 500000, relevanceScore: 40 },
        { name: 'ios', displayName: 'r/ios', title: 'iOS', description: 'iOS discussions', subscribers: 300000, relevanceScore: 35 }
      );
    }

    if (productLower.includes('android')) {
      fallbacks.push(
        { name: 'Android', displayName: 'r/Android', title: 'Android', description: 'Android discussions', subscribers: 800000, relevanceScore: 40 }
      );
    }

    // General tech fallback
    fallbacks.push(
      { name: 'technology', displayName: 'r/technology', title: 'Technology', description: 'Technology news and discussions', subscribers: 1000000, relevanceScore: 10 }
    );

    return fallbacks;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

export const subredditDiscoveryService = new SubredditDiscoveryService();