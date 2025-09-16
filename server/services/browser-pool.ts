import puppeteer, { Browser, Page } from 'puppeteer';
import puppeteerExtra from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import BlockResourcesPlugin from 'puppeteer-extra-plugin-block-resources';

// Configure puppeteer-extra with plugins
puppeteerExtra.use(StealthPlugin());
puppeteerExtra.use(BlockResourcesPlugin({
  // Block unnecessary resources to speed up page loading
  blockedTypes: new Set(['image' as const, 'font' as const, 'media' as const, 'stylesheet' as const]),
  // Allow essential resources for content extraction
  interceptResolutionPriority: 0,
}));

interface BrowserInstance {
  browser: Browser;
  pages: Page[];
  createdAt: number;
  lastUsed: number;
  isHealthy: boolean;
}

interface PoolConfig {
  minBrowsers: number;
  maxBrowsers: number;
  maxPagesPerBrowser: number;
  maxBrowserAge: number; // in milliseconds
  maxIdleTime: number; // in milliseconds
  healthCheckInterval: number; // in milliseconds
  launchOptions: any;
}

export class BrowserPoolService {
  private pool: BrowserInstance[] = [];
  private config: PoolConfig;
  private healthCheckTimer?: NodeJS.Timeout;
  private isShuttingDown = false;
  private isBrowserAvailable = false;
  private initializationAttempted = false;

  constructor(config: Partial<PoolConfig> = {}) {
    this.config = {
      minBrowsers: 2,
      maxBrowsers: 6,
      maxPagesPerBrowser: 8,
      maxBrowserAge: 30 * 60 * 1000, // 30 minutes
      maxIdleTime: 10 * 60 * 1000, // 10 minutes
      healthCheckInterval: 5 * 60 * 1000, // 5 minutes
      launchOptions: {
        headless: true,
        args: [
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--disable-gpu',
          '--disable-web-security',
          '--disable-features=VizDisplayCompositor',
          '--no-first-run',
          '--no-zygote',
          '--single-process', // Better for container environments
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--window-size=1920,1080',
        ],
        defaultViewport: { width: 1920, height: 1080 },
        ignoreDefaultArgs: ['--disable-extensions'],
      },
      ...config,
    };

    this.startHealthCheck();
    // Lazy initialize the pool when first needed instead of constructor
    // this.initializePool();
  }

  private async initializePool(): Promise<void> {
    if (this.initializationAttempted) return;
    this.initializationAttempted = true;
    
    console.log(`Attempting to initialize browser pool with ${this.config.minBrowsers} browsers...`);
    
    try {
      // Try to create at least one browser to test if system supports it
      const testInstance = await this.createBrowserInstance();
      
      // If successful, create remaining browsers
      const promises = [];
      for (let i = 1; i < this.config.minBrowsers; i++) {
        promises.push(
          this.createBrowserInstance().catch((error: unknown) => {
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.warn(`Failed to create browser instance ${i + 1}:`, errorMessage);
            return null;
          })
        );
      }
      
      await Promise.all(promises);
      this.isBrowserAvailable = this.pool.length > 0;
      
      if (this.isBrowserAvailable) {
        console.log(`Browser pool initialized with ${this.pool.length} browsers`);
      } else {
        console.warn('Browser pool initialization failed - no browsers available');
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.warn('Browser functionality is not available in this environment:', errorMessage);
      console.log('The application will continue to run with limited extraction capabilities');
      this.isBrowserAvailable = false;
    }
  }

  private async createBrowserInstance(): Promise<BrowserInstance> {
    try {
      console.log('Attempting to launch browser with Puppeteer...');
      const browser = await puppeteerExtra.launch(this.config.launchOptions);
      
      const instance: BrowserInstance = {
        browser,
        pages: [],
        createdAt: Date.now(),
        lastUsed: Date.now(),
        isHealthy: true,
      };

      // Set up error handling for the browser instance
      browser.on('disconnected', () => {
        console.warn('Browser instance disconnected, marking as unhealthy');
        instance.isHealthy = false;
        this.removeBrowserInstance(instance);
      });

      this.pool.push(instance);
      console.log('Browser instance created successfully');
      return instance;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('Failed to create browser instance:', errorMessage);
      
      // Check for common system dependency issues
      if (errorMessage.includes('libglib') || errorMessage.includes('shared libraries')) {
        console.error('Missing system dependencies for Chrome/Chromium. Browser-based extraction will be disabled.');
      } else if (errorMessage.includes('No usable sandbox')) {
        console.error('Sandbox issues detected. Browser-based extraction will be disabled.');
      }
      
      throw error;
    }
  }

  private removeBrowserInstance(instance: BrowserInstance): void {
    const index = this.pool.indexOf(instance);
    if (index > -1) {
      this.pool.splice(index, 1);
      
      // Close all pages first
      instance.pages.forEach(page => {
        page.close().catch(err => console.warn('Error closing page:', err));
      });
      
      // Close browser
      instance.browser.close().catch(err => console.warn('Error closing browser:', err));
    }
  }

  private startHealthCheck(): void {
    this.healthCheckTimer = setInterval(async () => {
      await this.performHealthCheck();
    }, this.config.healthCheckInterval);
  }

  private async performHealthCheck(): Promise<void> {
    if (this.isShuttingDown) return;

    const now = Date.now();
    const instancesToRemove: BrowserInstance[] = [];

    // Check each browser instance
    for (const instance of this.pool) {
      const age = now - instance.createdAt;
      const idleTime = now - instance.lastUsed;

      // Mark for removal if too old, idle, or unhealthy
      if (!instance.isHealthy || 
          age > this.config.maxBrowserAge || 
          (idleTime > this.config.maxIdleTime && this.pool.length > this.config.minBrowsers)) {
        instancesToRemove.push(instance);
        continue;
      }

      // Health check: try to create a page
      try {
        const testPage = await instance.browser.newPage();
        await testPage.close();
      } catch (error) {
        console.warn('Browser health check failed:', error);
        instance.isHealthy = false;
        instancesToRemove.push(instance);
      }
    }

    // Remove unhealthy instances
    for (const instance of instancesToRemove) {
      console.log(`Removing browser instance (healthy: ${instance.isHealthy}, age: ${(now - instance.createdAt) / 1000}s, idle: ${(now - instance.lastUsed) / 1000}s)`);
      this.removeBrowserInstance(instance);
    }

    // Ensure we have minimum browsers
    const neededBrowsers = this.config.minBrowsers - this.pool.length;
    if (neededBrowsers > 0) {
      console.log(`Creating ${neededBrowsers} new browser instances to maintain minimum pool size`);
      const promises = [];
      for (let i = 0; i < neededBrowsers; i++) {
        promises.push(this.createBrowserInstance().catch(err => {
          console.error('Failed to create replacement browser:', err);
        }));
      }
      await Promise.all(promises);
    }

    console.log(`Health check complete. Pool size: ${this.pool.length}, Healthy: ${this.pool.filter(i => i.isHealthy).length}`);
  }

  async isBrowserSupported(): Promise<boolean> {
    // Lazy initialize if not attempted yet
    if (!this.initializationAttempted) {
      await this.initializePool();
    }
    return this.isBrowserAvailable;
  }

  async acquirePage(): Promise<{ page: Page; releasePage: () => Promise<void> }> {
    // Lazy initialize if not attempted yet
    if (!this.initializationAttempted) {
      await this.initializePool();
    }
    
    if (!this.isBrowserAvailable) {
      throw new Error('Browser functionality is not available. Please check system dependencies.');
    }
    let selectedInstance: BrowserInstance | null = null;

    // Find the best browser instance (healthy, not overloaded)
    for (const instance of this.pool) {
      if (instance.isHealthy && instance.pages.length < this.config.maxPagesPerBrowser) {
        selectedInstance = instance;
        break;
      }
    }

    // If no suitable browser found and we can create more, create one
    if (!selectedInstance && this.pool.length < this.config.maxBrowsers) {
      console.log('Creating new browser instance for page acquisition');
      try {
        selectedInstance = await this.createBrowserInstance();
      } catch (error) {
        console.error('Failed to create new browser instance:', error);
      }
    }

    // If still no browser, use the least loaded one
    if (!selectedInstance) {
      selectedInstance = this.pool
        .filter(i => i.isHealthy)
        .sort((a, b) => a.pages.length - b.pages.length)[0];
    }

    if (!selectedInstance) {
      throw new Error('No healthy browser instances available');
    }

    // Create a new page
    try {
      const page = await selectedInstance.browser.newPage();
      selectedInstance.pages.push(page);
      selectedInstance.lastUsed = Date.now();

      // Configure page settings
      await this.configurePage(page);

      const releasePage = async () => {
        try {
          const pageIndex = selectedInstance!.pages.indexOf(page);
          if (pageIndex > -1) {
            selectedInstance!.pages.splice(pageIndex, 1);
          }
          await page.close();
        } catch (error) {
          console.warn('Error releasing page:', error);
        }
      };

      return { page, releasePage };
    } catch (error) {
      console.error('Failed to create page:', error);
      selectedInstance.isHealthy = false;
      throw error;
    }
  }

  private async configurePage(page: Page): Promise<void> {
    // Set enhanced user agent rotation
    const userAgents = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15'
    ];
    
    const randomUserAgent = userAgents[Math.floor(Math.random() * userAgents.length)];
    await page.setUserAgent(randomUserAgent);

    // Set additional headers
    await page.setExtraHTTPHeaders({
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Ch-Ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"Windows"',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1'
    });

    // Enable request interception for advanced blocking
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const resourceType = request.resourceType();
      const url = request.url();

      // Block unnecessary resources but allow essential ones
      if (resourceType === 'image' || resourceType === 'font' || 
          resourceType === 'media' || resourceType === 'other') {
        request.abort();
      } else if (url.includes('ads') || url.includes('analytics') || 
                 url.includes('tracking') || url.includes('metrics')) {
        request.abort();
      } else {
        request.continue();
      }
    });

    // Set viewport with some randomization
    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 1536, height: 864 },
      { width: 1440, height: 900 }
    ];
    const randomViewport = viewports[Math.floor(Math.random() * viewports.length)];
    await page.setViewport(randomViewport);
  }

  getPoolStats(): {
    totalBrowsers: number;
    healthyBrowsers: number;
    totalPages: number;
    averageAge: number;
    averageIdleTime: number;
  } {
    const now = Date.now();
    const healthyBrowsers = this.pool.filter(i => i.isHealthy);
    
    return {
      totalBrowsers: this.pool.length,
      healthyBrowsers: healthyBrowsers.length,
      totalPages: this.pool.reduce((sum, instance) => sum + instance.pages.length, 0),
      averageAge: this.pool.length > 0 
        ? this.pool.reduce((sum, instance) => sum + (now - instance.createdAt), 0) / this.pool.length / 1000
        : 0,
      averageIdleTime: this.pool.length > 0
        ? this.pool.reduce((sum, instance) => sum + (now - instance.lastUsed), 0) / this.pool.length / 1000
        : 0
    };
  }

  async shutdown(): Promise<void> {
    console.log('Shutting down browser pool...');
    this.isShuttingDown = true;
    
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
    }

    const promises = this.pool.map(async (instance) => {
      try {
        // Close all pages first
        await Promise.all(instance.pages.map(page => page.close().catch(() => {})));
        // Close the browser
        await instance.browser.close();
      } catch (error) {
        console.warn('Error during browser shutdown:', error);
      }
    });

    await Promise.all(promises);
    this.pool = [];
    console.log('Browser pool shut down complete');
  }
}

// Singleton instance
let browserPoolInstance: BrowserPoolService | null = null;

export const getBrowserPool = (): BrowserPoolService => {
  if (!browserPoolInstance) {
    browserPoolInstance = new BrowserPoolService();
    
    // Handle graceful shutdown
    process.on('SIGTERM', async () => {
      console.log('Received SIGTERM, shutting down browser pool...');
      await browserPoolInstance?.shutdown();
      process.exit(0);
    });

    process.on('SIGINT', async () => {
      console.log('Received SIGINT, shutting down browser pool...');
      await browserPoolInstance?.shutdown();
      process.exit(0);
    });
  }
  
  return browserPoolInstance;
};