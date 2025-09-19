// Utility for processing text to make URLs clickable with page titles

interface LinkInfo {
  url: string;
  title: string;
  isLoading: boolean;
}

const linkCache = new Map<string, string>();

export const extractUrls = (text: string): string[] => {
  // Enhanced URL regex that captures various URL formats
  const urlRegex = /(https?:\/\/(?:[-\w.])+(?:\:[0-9]+)?(?:\/(?:[\w\/_.])*(?:\?(?:[\w&=%.])*)?(?:\#(?:[\w.])*)?)?)/gi;
  const matches = text.match(urlRegex);
  return matches ? Array.from(new Set(matches)) : []; // Remove duplicates
};

export const fetchPageTitle = async (url: string): Promise<string> => {
  // Check cache first
  if (linkCache.has(url)) {
    return linkCache.get(url)!;
  }

  try {
    const response = await fetch(`/api/fetch-page-title`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) {
      throw new Error('Failed to fetch page title');
    }

    const data = await response.json();
    const title = data.title || url;
    
    // Cache the result
    linkCache.set(url, title);
    return title;
  } catch (error) {
    console.warn('Failed to fetch page title for', url, error);
    // Cache the URL as fallback
    linkCache.set(url, url);
    return url;
  }
};

export const formatUrlForDisplay = (url: string): string => {
  try {
    const urlObj = new URL(url);
    return urlObj.hostname + (urlObj.pathname !== '/' ? urlObj.pathname : '');
  } catch {
    return url;
  }
};