import { useState, useEffect } from 'react';
import { ExternalLink } from 'lucide-react';
import { extractUrls, fetchPageTitle, formatUrlForDisplay } from '@/utils/linkProcessor';

interface TextWithLinksProps {
  text: string;
  className?: string;
}

interface LinkInfo {
  url: string;
  title: string;
  isLoading: boolean;
}

export default function TextWithLinks({ text, className = "" }: TextWithLinksProps) {
  const [linkInfo, setLinkInfo] = useState<Map<string, LinkInfo>>(new Map());

  useEffect(() => {
    const urls = extractUrls(text);
    
    if (urls.length === 0) return;

    // Initialize loading state for all URLs
    const initialLinkInfo = new Map<string, LinkInfo>();
    urls.forEach(url => {
      initialLinkInfo.set(url, {
        url,
        title: formatUrlForDisplay(url),
        isLoading: true
      });
    });
    setLinkInfo(initialLinkInfo);

    // Fetch titles for all URLs
    const fetchTitles = async () => {
      const titlePromises = urls.map(async (url) => {
        try {
          const title = await fetchPageTitle(url);
          return { url, title, isLoading: false };
        } catch (error) {
          return { 
            url, 
            title: formatUrlForDisplay(url), 
            isLoading: false 
          };
        }
      });

      const results = await Promise.allSettled(titlePromises);
      
      setLinkInfo(prev => {
        const updated = new Map(prev);
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') {
            updated.set(result.value.url, result.value);
          } else {
            // Fallback for failed requests
            const url = urls[index];
            updated.set(url, {
              url,
              title: formatUrlForDisplay(url),
              isLoading: false
            });
          }
        });
        return updated;
      });
    };

    fetchTitles();
  }, [text]);

  const renderTextWithLinks = (text: string) => {
    const urls = extractUrls(text);
    
    if (urls.length === 0) {
      return text;
    }

    // Split text by URLs and create elements
    let parts: (string | JSX.Element)[] = [text];
    
    urls.forEach((url, urlIndex) => {
      const newParts: (string | JSX.Element)[] = [];
      
      parts.forEach((part, partIndex) => {
        if (typeof part === 'string') {
          const splitParts = part.split(url);
          
          for (let i = 0; i < splitParts.length; i++) {
            if (i > 0) {
              // Add link element
              const info = linkInfo.get(url);
              const displayTitle = info?.title || formatUrlForDisplay(url);
              const isLoading = info?.isLoading || false;
              
              newParts.push(
                <a
                  key={`${urlIndex}-${partIndex}-${i}`}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                  data-testid={`link-${urlIndex}`}
                >
                  {isLoading ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="animate-pulse">Loading...</span>
                      <ExternalLink className="w-3 h-3" />
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      {displayTitle}
                      <ExternalLink className="w-3 h-3" />
                    </span>
                  )}
                </a>
              );
            }
            
            if (splitParts[i]) {
              newParts.push(splitParts[i]);
            }
          }
        } else {
          newParts.push(part);
        }
      });
      
      parts = newParts;
    });

    return (
      <span>
        {parts.map((part, index) => 
          typeof part === 'string' ? (
            <span key={`text-${index}`}>{part}</span>
          ) : (
            part
          )
        )}
      </span>
    );
  };

  return (
    <div className={className}>
      {renderTextWithLinks(text)}
    </div>
  );
}