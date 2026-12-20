export interface WritingDetail {
  books?: { bookId: string; words: number }[];
  hourlyDate?: string;
  hourlyWords?: number[];
}

export interface AiNovelStatisticsHistoryItem extends AiNovelStatisticsDailyItem {
  chatTokens?: number;
  embeddingTokens?: number;
}

export interface AiNovelStatisticsDailyItem {
  date: string;
  words: number;
  tokens: number;
  active: boolean;
}

export interface AiNovelStatisticsOverview {
  totalWorks: number;
  totalWords: number;
  totalChapters: number;
  activeWritingDays: number;
}

export interface AiNovelStatisticsRecentActivity {
  wordsToday: number;
  wordsThisMonth: number;
  tokensToday: number;
  tokensThisMonth: number;
  activeWritingDaysLast30Days: number;
}

export interface AiNovelStatisticsSummaryCard {
  totalWords: number;
  totalTokens: number;
}

export interface AiNovelStatisticsDocument {
  timezone: string;
  generatedAt: string;
  overview: AiNovelStatisticsOverview;
  recentActivity: AiNovelStatisticsRecentActivity;
  books?: WritingDetail["books"];
  writingTrend: {
    hours?: { hour: number; words: number; tokens: number }[];
    history?: AiNovelStatisticsHistoryItem[];
    days: AiNovelStatisticsDailyItem[];
  };
  summaryCard: AiNovelStatisticsSummaryCard;
}

export interface AiNovelStatisticsSnapshotDailyInput {
  date: string;
  words: number;
  active?: boolean;
}

export interface AiNovelStatisticsSnapshotRequest extends WritingDetail {
  accountId: string;
  totalWorks: number;
  totalWords: number;
  totalChapters: number;
  activeWritingDays: number;
  daily?: AiNovelStatisticsSnapshotDailyInput[];
}

export interface AiNovelStatisticsSnapshotResponse {
  accepted: true;
  updatedAt: string;
}

export interface AiNovelStatisticsSnapshotRecord extends WritingDetail {
  appId: string;
  userId: string;
  totalWorks: number;
  totalWords: number;
  totalChapters: number;
  activeWritingDays: number;
  updatedAt: string;
}

export interface AiNovelDailyStatisticsRecord {
  chatTokens?: number;
  embeddingTokens?: number;
  hourlyTokens?: Record<number, number>;
  appId: string;
  userId: string;
  date: string;
  words: number;
  tokens: number;
  active: boolean;
  updatedAt: string;
}
