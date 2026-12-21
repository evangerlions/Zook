import { ApplicationError, badRequest, payloadTooLarge, tooManyRequests } from "../shared/errors.ts";
import type {
  AdminFeedbackAttachmentContentDocument,
  AdminFeedbackItemDocument,
  AdminFeedbackListDocument,
  AdminFeedbackStatusUpdateDocument,
  AuthContext,
  FeedbackAttachmentRecord,
  FeedbackRecord,
  FeedbackSubmitDocument,
} from "../shared/types.ts";
import { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import { PersistentFileStore } from "../infrastructure/files/persistent-file-store.ts";
import { FEEDBACK_STATUSES, type FeedbackStatus } from "../shared/types/records.ts";
import { randomId, sha256 } from "../shared/utils.ts";
import { parseFeedbackAttachment, removeFeedbackAttachments, saveFeedbackAttachments, readFeedbackAttachment } from "./feedback-attachments.ts";
import type { AppRemoteLogPullService } from "./app-remote-log-pull.service.ts";

const AI_NOVEL_APP_ID = "ai_novel";
const MAX_MESSAGE_CHARS = 10_000;
const MIN_MESSAGE_CHARS = 20;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_METADATA_BYTES = 8 * 1024;
const MAX_USER_IMAGE_BYTES_PER_DAY = 25 * 1024 * 1024;
const USER_HOURLY_LIMIT = 5;
const USER_DAILY_LIMIT = 20;
const IP_HOURLY_LIMIT = 20;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
interface SubmitFeedbackCommand {
  auth: AuthContext;
  message: unknown;
  attachments: unknown;
  ipAddress?: string;
  platform?: string;
  appVersion?: string;
  locale?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
  diagnosticDid?: string;
  submissionKey?: string;
}

type InternalFeedbackSubmit = FeedbackSubmitDocument & { replayed?: boolean };

type FeedbackSubmittedHandler = (feedback: Pick<
  FeedbackRecord,
  "id" | "userId" | "message" | "createdAt"
>) => Promise<void> | void;

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function normalizeMessage(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeLimit(limit?: unknown): number {
  const value = typeof limit === "number" ? limit : Number(limit);
  return Number.isFinite(value) ? Math.max(1, Math.min(Math.floor(value), 500)) : 100;
}

function parseFeedbackStatus(value: unknown, options: { required: boolean }): FeedbackStatus | undefined {
  if (value === undefined || value === null || value === "") {
    if (options.required) {
      badRequest("REQ_INVALID_BODY", "Feedback status is required.");
    }
    return undefined;
  }
  if (typeof value !== "string" || !FEEDBACK_STATUSES.includes(value as FeedbackStatus)) {
    badRequest("REQ_INVALID_BODY", "Feedback status must be new, doing, or done.");
  }
  return value as FeedbackStatus;
}

export class FeedbackService {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly fileStore: PersistentFileStore,
    private readonly onSubmitted?: FeedbackSubmittedHandler,
    private readonly remoteLogPullService?: AppRemoteLogPullService,
  ) {}

  async submit(command: SubmitFeedbackCommand): Promise<FeedbackSubmitDocument> {
    const result = await this.doSubmit(command);
    if (!result.replayed && command.diagnosticDid && this.remoteLogPullService) {
      try {
        result.logTask = await this.remoteLogPullService.createFeedbackSnapshot(
          command.auth.appId, command.auth.userId, command.diagnosticDid, result.id,
        );
      } catch {
        // A saved feedback must remain successful if diagnostic setup fails.
      }
    }
    const { replayed: _replayed, ...publicResult } = result;
    return publicResult;
  }

  private async doSubmit(command: SubmitFeedbackCommand): Promise<InternalFeedbackSubmit> {
    if (command.auth.appId !== AI_NOVEL_APP_ID) {
      badRequest("AUTH_APP_SCOPE_MISMATCH", "Feedback can only be submitted from ai_novel.");
    }

    const message = typeof command.message === "string" ? command.message.trim() : "";
    if (!message) {
      badRequest("REQ_INVALID_BODY", "Feedback content is required.");
    }
    const messageLength = [...message].length;
    if (messageLength < MIN_MESSAGE_CHARS) {
      badRequest("REQ_INVALID_BODY", `Feedback content must be at least ${MIN_MESSAGE_CHARS} characters.`);
    }
    if (messageLength > MAX_MESSAGE_CHARS) {
      badRequest("REQ_INVALID_BODY", "Feedback content is too long.");
    }
    if (command.metadata && Buffer.byteLength(JSON.stringify(command.metadata), "utf8") > MAX_METADATA_BYTES) {
      badRequest("REQ_INVALID_BODY", "Feedback diagnostics are too large.");
    }

    const rawAttachments = command.attachments === undefined ? [] : command.attachments;
    if (!Array.isArray(rawAttachments)) {
      badRequest("REQ_INVALID_BODY", "Feedback attachments must be an array.");
    }
    if (rawAttachments.length > MAX_ATTACHMENTS) {
      badRequest("REQ_INVALID_BODY", "Feedback supports at most 5 images.");
    }
    const attachments = rawAttachments.map((input, index) => parseFeedbackAttachment(input, index, MAX_ATTACHMENT_BYTES));
    const totalAttachmentBytes = attachments.reduce((sum, item) => sum + item.sizeBytes, 0);
    if (totalAttachmentBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      payloadTooLarge("REQ_INVALID_BODY", "Feedback images are too large.");
    }

    const submissionKey = command.submissionKey?.trim();
    if (submissionKey && !/^[A-Za-z0-9_-]{16,80}$/.test(submissionKey)) {
      badRequest("REQ_INVALID_BODY", "Invalid feedback submission key.");
    }
    const submissionKeyHash = submissionKey ? sha256(submissionKey) : undefined;
    const fingerprint = submissionKeyHash ? sha256(JSON.stringify({
      message, attachments: attachments.map((item) => ({
        fileName: item.fileName, mimeType: item.mimeType,
        content: sha256(item.content.toString("base64")),
      })),
    })) : undefined;
    const ipHash = command.ipAddress?.trim() ? sha256(command.ipAddress.trim()) : undefined;
    const messageHash = sha256(normalizeMessage(message).toLowerCase());
    const now = new Date().toISOString();
    const feedbackId = randomId("feedback");
    const attachmentRecords = await saveFeedbackAttachments(this.fileStore, {
      id: feedbackId, appId: command.auth.appId, userId: command.auth.userId,
    }, attachments, now);

    const record: FeedbackRecord = {
      id: feedbackId,
      appId: command.auth.appId,
      userId: command.auth.userId,
      message,
      messageHash,
      status: "new",
      platform: command.platform,
      appVersion: command.appVersion,
      locale: command.locale,
      ipHash,
      userAgent: command.userAgent,
      metadata: { ...Object.fromEntries(Object.entries(command.metadata ?? {}).filter(([key]) => !key.startsWith('_submission'))), ...(submissionKeyHash ? {
        _submissionKeyHash: submissionKeyHash, _submissionFingerprint: fingerprint,
      } : {}) },
      attachmentCount: attachmentRecords.length,
      createdAt: now,
      updatedAt: now,
    };
    const keys = ["feedback:user:" + command.auth.userId];
    if (ipHash) keys.push("feedback:ip:" + ipHash);
    let submitted = false;
    try {
      const replay = await this.database.withResourceTransaction(keys, async () => {
        if (submissionKeyHash) {
          const recent = await this.database.listFeedbackRecords({
            appId: command.auth.appId, userId: command.auth.userId,
            createdAtFromIso: daysAgo(1), limit: 500,
          });
          const existing = recent.find((item) => item.metadata._submissionKeyHash === submissionKeyHash);
          if (existing) {
            if (existing.metadata._submissionFingerprint !== fingerprint)
              badRequest("REQ_INVALID_BODY", "Feedback submission key was reused with different content.");
            return { accepted: true, id: existing.id, attachmentCount: existing.attachmentCount, replayed: true };
          }
        }

        await this.enforceAbuseLimits({
          appId: command.auth.appId,
          userId: command.auth.userId,
          ipHash,
          messageHash,
          totalAttachmentBytes,
        });

        await this.database.withAiNovelAccounts([record.userId], async () => {
          const member = await this.database.findAppUser(record.appId, record.userId);
          if (member?.status !== "ACTIVE") throw new ApplicationError(403, "AUTH_APP_SCOPE_MISMATCH", "Inactive feedback owner.");
          await this.database.insertFeedback(record, attachmentRecords);
        });
        return undefined;
      });
      if (replay) return { ...replay, accepted: true };
      submitted = true;
    } finally {
      if (!submitted && attachmentRecords.length) {
        // Retain attachments if the outcome of COMMIT is unknown.
        const saved = await Promise.resolve(this.database.listFeedbackAttachments([feedbackId])).catch(() => undefined);
        if (saved?.length === 0) await removeFeedbackAttachments(this.fileStore, attachmentRecords);
      }
    }
    void Promise.resolve()
      .then(() => this.onSubmitted?.(record))
      .catch(() => undefined);
    return {
      accepted: true,
      id: feedbackId,
      attachmentCount: attachmentRecords.length,
    };
  }

  async listAdminFeedback(input: {
    limit?: unknown;
    status?: unknown;
    needsReply?: boolean;
  } = {}): Promise<AdminFeedbackListDocument> {
    const records = await this.database.listFeedbackRecords({
      appId: AI_NOVEL_APP_ID,
      status: parseFeedbackStatus(input.status, { required: false }),
      limit: normalizeLimit(input.limit),
      needsReply: input.needsReply,
      orderByActivity: true,
    });
    const attachments = await this.database.listFeedbackAttachments(records.map((item) => item.id));
    const logTasks = [];
    for (const record of records) {
      const id = `feedback_log_${record.id}`;
      logTasks.push([id, await this.database.findClientLogUploadTask(id)] as const);
    }
    const logTaskById = new Map(logTasks);
    const attachmentGroups = new Map<string, FeedbackAttachmentRecord[]>();
    for (const attachment of attachments) {
      const group = attachmentGroups.get(attachment.feedbackId) ?? [];
      group.push(attachment);
      attachmentGroups.set(attachment.feedbackId, group);
    }

    const items: AdminFeedbackItemDocument[] = [];
    for (const record of records) {
      const user = await this.database.findUserById(record.userId);
      items.push({
        id: record.id,
        appId: record.appId,
        userId: record.userId,
        userEmail: user?.email,
        userAgent: record.userAgent,
        message: record.message,
        status: record.status,
        platform: record.platform,
        appVersion: record.appVersion,
        locale: record.locale,
        metadata: Object.fromEntries(Object.entries(record.metadata).filter(([key]) => !key.startsWith('_submission'))),
        logTask: (() => {
          const task = logTaskById.get(`feedback_log_${record.id}`);
          if (!task) return undefined;
          const expired = task.status === "CLAIMED" && task.claimExpireAt &&
            new Date(task.claimExpireAt).getTime() <= Date.now();
          return { taskId: task.id, status: expired ? "FAILED" : task.status, hasFile: Boolean(task.uploadedFilePath), did: task.did };
        })(),
        attachmentCount: record.attachmentCount,
        attachments: (attachmentGroups.get(record.id) ?? []).map((attachment) => ({
          id: attachment.id,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          width: attachment.width,
          height: attachment.height,
          createdAt: attachment.createdAt,
        })),
        createdAt: record.createdAt,
        updatedAt: record.conversationUpdatedAt ?? record.createdAt,
        needsReply: record.status !== "done" && record.needsReply,
      });
    }

    return {
      app: AI_NOVEL_APP_ID,
      items,
    };
  }

  async updateAdminFeedbackStatus(
    feedbackId: string,
    statusInput: unknown,
  ): Promise<AdminFeedbackStatusUpdateDocument> {
    const id = feedbackId.trim();
    if (!id) {
      badRequest("REQ_INVALID_BODY", "Feedback id is required.");
    }
    const status = parseFeedbackStatus(statusInput, { required: true });
    const updated = await this.database.updateFeedbackStatus(AI_NOVEL_APP_ID, id, status);
    if (!updated) {
      throw new ApplicationError(404, "REQ_INVALID_BODY", "Feedback was not found.");
    }
    return {
      app: AI_NOVEL_APP_ID,
      id: updated.id,
      status: updated.status,
      updatedAt: updated.updatedAt,
    };
  }

  async readAdminAttachment(
    feedbackId: string,
    attachmentId: string,
  ): Promise<AdminFeedbackAttachmentContentDocument> {
    const attachment = await this.database.findFeedbackAttachment(
      AI_NOVEL_APP_ID,
      feedbackId,
      attachmentId,
    );
    if (!attachment) {
      badRequest("REQ_INVALID_BODY", "Feedback attachment not found.");
    }
    return await readFeedbackAttachment(this.fileStore, attachment);
  }

  private async enforceAbuseLimits(input: {
    appId: string;
    userId: string;
    ipHash?: string;
    messageHash: string;
    totalAttachmentBytes: number;
  }): Promise<void> {
    const userHour = await this.database.listFeedbackRecords({
      appId: input.appId,
      userId: input.userId,
      createdAtFromIso: hoursAgo(1),
      limit: 500,
    });
    if (userHour.length >= USER_HOURLY_LIMIT) {
      tooManyRequests("AUTH_RATE_LIMITED", "Feedback submission limit reached.");
    }
    if (
      userHour.some((item) =>
        item.messageHash === input.messageHash &&
        Date.now() - new Date(item.createdAt).getTime() <= DUPLICATE_WINDOW_MS
      )
    ) {
      badRequest("REQ_INVALID_BODY", "Duplicate feedback was already submitted recently.");
    }

    const userDay = await this.database.listFeedbackRecords({
      appId: input.appId,
      userId: input.userId,
      createdAtFromIso: daysAgo(1),
      limit: 500,
    });
    if (userDay.length >= USER_DAILY_LIMIT) {
      tooManyRequests("AUTH_RATE_LIMITED", "Feedback daily submission limit reached.");
    }
    const existingAttachments = await this.database.listFeedbackAttachments(userDay.map((item) => item.id));
    const usedImageBytes = existingAttachments.reduce((sum, item) => sum + item.sizeBytes, 0);
    if (usedImageBytes + input.totalAttachmentBytes > MAX_USER_IMAGE_BYTES_PER_DAY) {
      tooManyRequests("AUTH_RATE_LIMITED", "Feedback image daily limit reached.");
    }

    if (input.ipHash) {
      const ipHour = await this.database.listFeedbackRecords({
        appId: input.appId,
        ipHash: input.ipHash,
        createdAtFromIso: hoursAgo(1),
        limit: 500,
      });
      if (ipHour.length >= IP_HOURLY_LIMIT) {
        tooManyRequests("AUTH_RATE_LIMITED", "Feedback submission limit reached.");
      }
    }
  }
}
