import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, integer, vector, jsonb, boolean, pgEnum } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// Metadata types
export interface CustomDomain {
  originalUrl: string;
  domain: string;
}

export interface ResearchSessionMetadata {
  customDomains?: CustomDomain[];
  stackoverflowTags?: string[];
}

// Zod schemas for metadata validation
export const customDomainSchema = z.object({
  originalUrl: z.string().url("Must be a valid URL"),
  domain: z.string().min(1, "Domain cannot be empty")
});

export const researchSessionMetadataSchema = z.object({
  customDomains: z.array(customDomainSchema).optional(),
  stackoverflowTags: z.array(z.string()).optional()
}).optional();

export const sessionStatusEnum = pgEnum('session_status', ['active', 'completed', 'paused', 'error']);
export const websiteEnum = pgEnum('website', ['reddit', 'twitter', 'youtube', 'stackoverflow', 'custom']);

export const researchSessions = pgTable("research_sessions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  product: text("product").notNull(),
  timeframe: text("timeframe").notNull(),
  websites: text("websites").array().notNull(),
  customWebsites: text("custom_websites").array(),
  status: sessionStatusEnum("status").notNull().default('active'),
  totalComments: integer("total_comments").notNull().default(0),
  pagesCrawled: integer("pages_crawled").notNull().default(0),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const comments = pgTable("comments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  sourceUrl: text("source_url").notNull(),
  anchorUrl: text("anchor_url"),
  username: text("username"),
  content: text("content").notNull(),
  datePosted: timestamp("date_posted"),
  dateRetrieved: timestamp("date_retrieved").notNull().defaultNow(),
  languageCode: varchar("language_code", { length: 5 }).notNull().default('en'),
  website: websiteEnum("website").notNull(),
  metadata: jsonb("metadata"),
  embedding: vector("embedding", { dimensions: 1536 }),
});

export const questions = pgTable("questions", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  question: text("question").notNull(),
  answer: text("answer"),
  sources: jsonb("sources"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const crawlQueue = pgTable("crawl_queue", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  url: text("url").notNull(),
  website: websiteEnum("website").notNull(),
  processed: boolean("processed").notNull().default(false),
  failed: boolean("failed").notNull().default(false),
  retryCount: integer("retry_count").notNull().default(0),
  nextRetryAt: timestamp("next_retry_at"),
  lastErrorAt: timestamp("last_error_at"),
  lastErrorCode: integer("last_error_code"),
  lastErrorMessage: text("last_error_message"),
  lastErrorType: text("last_error_type"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const discoveredSubreddits = pgTable("discovered_subreddits", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  name: text("name").notNull(),
  displayName: text("display_name").notNull(),
  title: text("title"),
  description: text("description"),
  subscribers: integer("subscribers"),
  relevanceScore: integer("relevance_score").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const selectedSubreddits = pgTable("selected_subreddits", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  subredditName: text("subreddit_name").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const crawlCooldownStateEnum = pgEnum('crawl_cooldown_state', ['idle', 'cooldown', 'blocked']);

export const crawlCooldowns = pgTable("crawl_cooldowns", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  sessionId: varchar("session_id").notNull().references(() => researchSessions.id, { onDelete: 'cascade' }),
  website: websiteEnum("website").notNull(),
  state: crawlCooldownStateEnum("state").notNull().default('idle'),
  nextRetryAt: timestamp("next_retry_at"),
  retryCount: integer("retry_count").notNull().default(0),
  lastErrorType: text("last_error_type"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Relations
export const researchSessionsRelations = relations(researchSessions, ({ many }) => ({
  comments: many(comments),
  questions: many(questions),
  crawlQueue: many(crawlQueue),
  discoveredSubreddits: many(discoveredSubreddits),
  selectedSubreddits: many(selectedSubreddits),
  crawlCooldowns: many(crawlCooldowns),
}));

export const commentsRelations = relations(comments, ({ one }) => ({
  session: one(researchSessions, {
    fields: [comments.sessionId],
    references: [researchSessions.id],
  }),
}));

export const questionsRelations = relations(questions, ({ one }) => ({
  session: one(researchSessions, {
    fields: [questions.sessionId],
    references: [researchSessions.id],
  }),
}));

export const crawlQueueRelations = relations(crawlQueue, ({ one }) => ({
  session: one(researchSessions, {
    fields: [crawlQueue.sessionId],
    references: [researchSessions.id],
  }),
}));

export const discoveredSubredditsRelations = relations(discoveredSubreddits, ({ one }) => ({
  session: one(researchSessions, {
    fields: [discoveredSubreddits.sessionId],
    references: [researchSessions.id],
  }),
}));

export const selectedSubredditsRelations = relations(selectedSubreddits, ({ one }) => ({
  session: one(researchSessions, {
    fields: [selectedSubreddits.sessionId],
    references: [researchSessions.id],
  }),
}));

export const crawlCooldownsRelations = relations(crawlCooldowns, ({ one }) => ({
  session: one(researchSessions, {
    fields: [crawlCooldowns.sessionId],
    references: [researchSessions.id],
  }),
}));

// Insert schemas
export const insertResearchSessionSchema = createInsertSchema(researchSessions).omit({
  id: true,
  totalComments: true,
  pagesCrawled: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  metadata: researchSessionMetadataSchema
});

export const insertCommentSchema = createInsertSchema(comments).omit({
  id: true,
  dateRetrieved: true,
  embedding: true,
});

export const insertQuestionSchema = createInsertSchema(questions).omit({
  id: true,
  createdAt: true,
});

export const insertCrawlQueueSchema = createInsertSchema(crawlQueue).omit({
  id: true,
  processed: true,
  failed: true,
  retryCount: true,
  nextRetryAt: true,
  lastErrorAt: true,
  lastErrorCode: true,
  lastErrorMessage: true,
  lastErrorType: true,
  createdAt: true,
});

export const insertDiscoveredSubredditSchema = createInsertSchema(discoveredSubreddits).omit({
  id: true,
  createdAt: true,
});

export const insertSelectedSubredditSchema = createInsertSchema(selectedSubreddits).omit({
  id: true,
  createdAt: true,
});

export const insertCrawlCooldownSchema = createInsertSchema(crawlCooldowns).omit({
  id: true,
  updatedAt: true,
});

// Types
export type InsertResearchSession = z.infer<typeof insertResearchSessionSchema>;
export type InsertComment = z.infer<typeof insertCommentSchema>;
export type InsertQuestion = z.infer<typeof insertQuestionSchema>;
export type InsertCrawlQueue = z.infer<typeof insertCrawlQueueSchema>;
export type InsertDiscoveredSubreddit = z.infer<typeof insertDiscoveredSubredditSchema>;
export type InsertSelectedSubreddit = z.infer<typeof insertSelectedSubredditSchema>;
export type InsertCrawlCooldown = z.infer<typeof insertCrawlCooldownSchema>;

export type ResearchSession = typeof researchSessions.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type CrawlQueue = typeof crawlQueue.$inferSelect;
export type DiscoveredSubreddit = typeof discoveredSubreddits.$inferSelect;
export type SelectedSubreddit = typeof selectedSubreddits.$inferSelect;
export type CrawlCooldown = typeof crawlCooldowns.$inferSelect;
