# Customer Insights Agent

A powerful customer insights research platform that automatically crawls and analyzes customer feedback from various online sources (Reddit, Twitter, YouTube, Stack Overflow) to provide AI-powered insights about products and services.

![Customer Insights Agent Interface](attached_assets/generated_images/Customer_insights_app_interface_9c2f19d0.png)

## Overview

This application combines web crawling, vector database technology, and natural language processing to collect, embed, and query customer comments in real-time. It's designed to help businesses understand what customers are really saying about products across different platforms.

### Key Features

- **Multi-Platform Crawling**: Extracts feedback from Reddit, Twitter/X, YouTube, and Stack Overflow
- **AI-Powered Analysis**: Uses OpenAI GPT and embeddings for intelligent insights
- **Real-time Processing**: Live progress updates during crawling sessions
- **Semantic Search**: Vector-based similarity search for relevant customer feedback
- **Rate Limiting Protection**: Built-in throttling to respect API limits across all platforms
- **Cost Optimization**: 90% reduction in OpenAI costs through intelligent processing

## Architecture

For detailed system architecture, user preferences, and technical implementation details, see [replit.md](./replit.md).

## Environment Variables

The following environment variables are required:

### Database
```
DATABASE_URL=postgresql://user:password@host:port/database
```

### OpenAI
```
OPENAI_API_KEY=your_openai_api_key
```

**How to get OpenAI API key:**
1. Go to https://platform.openai.com/
2. Sign up or log in to your account
3. Navigate to "API keys" in the left sidebar
4. Click "Create new secret key"
5. Copy the generated key and add it to your environment variables

### Reddit OAuth (Required)
```
REDDIT_CLIENT_ID=your_reddit_app_client_id
REDDIT_CLIENT_SECRET=your_reddit_app_client_secret
REDDIT_USERNAME=your_reddit_username
REDDIT_PASSWORD=your_reddit_password
```

**How to set up Reddit App:**
1. Go to https://www.reddit.com/prefs/apps
2. Create a new app and **select "script" as the app type**
3. Note the client ID and secret
4. Add credentials to environment variables

### Twitter/X API
```
X_BEARER_TOKEN=your_twitter_bearer_token
```

**How to get Twitter/X API Bearer Token:**
1. Go to https://developer.twitter.com/
2. Sign up for a developer account (requires approval)
3. Create a new app in the developer portal
4. Navigate to "Keys and tokens" tab
5. Generate a Bearer Token under "Authentication Tokens"
6. Copy the Bearer Token and add it to your environment variables

### YouTube Data API
```
YOUTUBE_API_KEY=your_youtube_api_key
```

**How to get YouTube Data API key:**
1. Go to https://console.cloud.google.com/
2. Create a new project or select an existing one
3. Enable the YouTube Data API v3 in the API Library
4. Navigate to "Credentials" in the left sidebar
5. Click "Create Credentials" > "API key"
6. Copy the generated API key and add it to your environment variables
7. (Optional) Restrict the API key to YouTube Data API for security

### Stack Exchange API
```
STACKEXCHANGE_API_KEY=your_stackexchange_api_key
```

**How to get Stack Exchange API key:**
1. Go to https://stackapps.com/
2. Log in with your Stack Overflow account
3. Click "Register your application" 
4. Fill out the application form with your app details
5. Once approved, you'll receive an API key
6. Copy the API key and add it to your environment variables
7. Note: Higher quotas are available with a registered key vs anonymous access

### Session Management
```
SESSION_SECRET=your_session_secret_key
```

**How to generate SESSION_SECRET:**
1. Generate a random string of at least 32 characters
2. You can use: `openssl rand -base64 32` or `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
3. Or use any secure random string generator
4. Keep this secret secure and never share it publicly

## Setup Instructions

### Prerequisites
- Node.js 18+ 
- PostgreSQL database (Neon serverless recommended)
- API keys for external services

### Installation

1. **Install dependencies:**
```bash
npm install
```

2. **Set up environment variables:**
   - In Replit: Use the Secrets tab (lock icon in left sidebar)
   - Locally: Create a `.env` file with the variables listed above

3. **Set up the database:**
```bash
npm run db:push
```

4. **Start the development server:**
```bash
npm run dev
```

The application will be available at `http://localhost:5000`

## Deployment

### Replit Deployment
1. Ensure all environment variables are set in the Secrets tab
2. The app auto-deploys when you publish your Replit project
3. Use the "Deploy" button in the Replit interface

### Manual Deployment
1. Build the application:
```bash
npm run build
```

2. Start the production server:
```bash
npm start
```

3. Ensure your PostgreSQL database is accessible from your deployment environment

### Database Migration
When deploying, run database migrations:
```bash
npm run db:push
```

**Note**: Use `npm run db:push --force` if you encounter data-loss warnings during development.

## Usage

1. **Create a Research Session**: Start by entering a product or topic to research
2. **Configure Sources**: Select which platforms to crawl (Reddit, Twitter, YouTube, Stack Overflow)
3. **Monitor Progress**: Watch real-time crawling progress with rate limiting status
4. **Ask Questions**: Once crawling is complete, ask questions about the collected feedback
5. **Get AI Insights**: Receive AI-generated answers based on actual customer comments

## Rate Limiting

The application includes comprehensive rate limiting for all API integrations:
- **Automatic Throttling**: Prevents hitting API limits before making requests
- **Visual Feedback**: UI shows rate limiting status and countdown timers
- **Graceful Handling**: Continues with other sources when limits are hit
- **Intelligent Retry**: Exponential backoff with jitter for optimal recovery

## Development

### Available Scripts
- `npm run dev` - Start development server
- `npm run build` - Build for production
- `npm run db:push` - Push database schema changes
- `npm run db:generate` - Generate migration files

### Project Structure
```
├── client/                 # React frontend
│   ├── src/
│   │   ├── components/     # UI components
│   │   ├── pages/         # Route pages
│   │   └── lib/           # Utilities
├── server/                # Express backend
│   ├── services/          # Business logic
│   ├── workers/           # Worker threads
│   └── routes.ts          # API routes
├── shared/                # Shared types and schemas
└── package.json
```

## Troubleshooting

### Common Issues

1. **Reddit 401 Unauthorized**: Ensure Reddit app is created as "script" type
2. **Database Connection**: Verify DATABASE_URL is correct
3. **Rate Limiting**: Check rate limiting status in the UI for guidance
4. **WebSocket Issues**: Ensure WebSocket connections are allowed in your environment

### Support

For issues or questions:
1. Check the rate limiting status in the UI
2. Review server logs for detailed error messages
3. Ensure all required environment variables are set
4. Verify API credentials are valid and have proper permissions

## License

This project is proprietary software. All rights reserved.