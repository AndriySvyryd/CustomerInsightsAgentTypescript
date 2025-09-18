# Customer Insights Agent

## Overview

This is a customer insights research platform that automatically crawls and analyzes customer feedback from various online sources (Reddit, Twitter, YouTube, Stack Overflow) to provide AI-powered insights about products. The application combines web crawling, vector database technology, and natural language processing to collect, embed, and query customer comments in real-time.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend Architecture
- **Framework**: React with TypeScript using Vite as the build tool
- **UI Components**: shadcn/ui component library built on top of Radix UI primitives
- **Styling**: Tailwind CSS with CSS variables for theming
- **State Management**: TanStack Query for server state management and caching
- **Routing**: Wouter for lightweight client-side routing
- **Real-time Updates**: WebSocket connections for live progress updates during crawling

### Backend Architecture
- **Runtime**: Node.js with Express.js REST API
- **Language**: TypeScript with ES modules
- **Database ORM**: Drizzle ORM with PostgreSQL as the database
- **Session Management**: PostgreSQL-based session storage
- **Worker Threads**: Parallel web scraping using Node.js worker threads
- **WebSocket Server**: Real-time communication for crawling progress updates

### Data Storage Solutions
- **Primary Database**: PostgreSQL (via Neon serverless) with vector extension support
- **Vector Database**: Built-in PostgreSQL vector columns for semantic search
- **Schema Design**: 
  - Research sessions with status tracking
  - Comments with embeddings for semantic search
  - Questions and AI-generated answers
  - Crawl queue for managing scraping tasks

### Authentication and Authorization
- Session-based authentication using connect-pg-simple
- No complex user management system - focuses on research session isolation

### AI and Machine Learning Integration
- **OpenAI Integration**: 
  - Text embeddings using text-embedding-3-small model
  - Answer generation using GPT-5 model
  - Semantic similarity search for relevant comment retrieval
- **Vector Search**: PostgreSQL vector columns with cosine similarity for finding relevant customer feedback
  - **Smart Question Enhancement**: Automatically adds product context to user questions if not already present to improve search relevance
  - **Product-aware Embeddings**: Vector search now includes product names in queries for more targeted results

### Web Scraping Architecture
- **Multi-threaded Crawling**: Worker threads for parallel data collection
- **Website-specific Extractors**: Custom parsers for Reddit, Twitter, YouTube, and Stack Overflow
- **Queue Management**: Database-backed crawl queue with retry logic
- **Rate Limiting**: Built-in delays and batch processing to respect website limits

### External Dependencies

- **Database**: Neon PostgreSQL serverless database
- **AI Services**: OpenAI API for embeddings and text generation
- **Web Scraping**: Custom implementation using Node.js fetch and Cheerio for HTML parsing
- **Real-time Communication**: Native WebSocket implementation
- **Development Tools**: Replit-specific plugins for development environment integration