import type { CompactionCounters } from "../ops/compaction-counters.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { StructuredLogger } from "../../infrastructure/logging/pino-logger.module.ts";
import type { LLMMessage, LlmRoutingIdentity } from "../../services/llm-manager.ts";
import type { ContentSafetyService } from "../../services/content-safety.service.ts";
import type { AiNovelChatResponse, AiNovelChatStreamChunk } from "./ai-novel-llm-types.ts";
import { normalizeMessages, requireSceneKey } from "./ai-novel-llm-request-validation.ts";

type Safety = Pick<ContentSafetyService, "assertUserInputAllowed">;
type RecoveryOptions = {
  requestId?: string;
  userId?: string;
  routingIdentity?: LlmRoutingIdentity;
  signal?: AbortSignal;
};

// Pi already keeps 20k recent tokens separately. Bound the additional history
// by UTF-8 bytes, below the normal 16k summary token allocation.
const maxBytes = 8192;
const opening = "<conversation>\n";
const closing = "\n</conversation>";

export function isHistory(scene: string, text: string) {
  return scene === "chat_compaction" && text.startsWith(opening) && text.includes(closing);
}

export function trimHistory(text: string): string {
  const history = text.slice(opening.length, text.lastIndexOf(closing));
  const messages = history.split(
    /\n\n(?=\[(?:User|Assistant|Assistant thinking|Assistant tool calls|Tool result)\]: )/,
  );
  let tail = messages.pop()!;
  if (Buffer.byteLength(tail) > maxBytes) {
    const bytes = Buffer.from(tail);
    let index = bytes.length - maxBytes;
    while ((bytes[index]! & 0xc0) === 0x80) index++;
    return bytes.toString("utf8", index);
  }
  while (messages.length) {
    const next = messages.pop()! + "\n\n" + tail;
    if (Buffer.byteLength(next) > maxBytes) break;
    tail = next;
  }
  return tail;
}

function sensitive(error: unknown): boolean {
  if (!(error instanceof ApplicationError)) return false;
  if (error.code === "AI_INPUT_CONTENT_SENSITIVE") return true;
  const details = error.details as Record<string, unknown> | undefined;
  return (
    details?.moderationDirection === "input" ||
    details?.moderationDirection === "output" ||
    [details?.errorCode, details?.errorType].some(
      (code) =>
        typeof code === "string" &&
        /^(?:data_?inspection_?failed|content_filter|content_policy_violation|sensitive_content|(?:(?:input|output)text)?sensitivecontentdetected(?:\.[\w.]+)?|(?:input|output)textriskdetection)$/i.test(
          code,
        ),
    )
  );
}

export async function recoverHistory(
  error: unknown,
  scene: string,
  messages: LLMMessage[],
  options: RecoveryOptions,
  safety?: Safety,
  logger?: StructuredLogger,
  counters?: CompactionCounters,
): Promise<string> {
  if (scene !== "chat_compaction" || options.signal?.aborted) throw error;
  const text = messages.findLast((m) => m.role === "user")?.content?.trim() ?? "";
  const meta = {
    appId: "ai_novel",
    uid: options.userId,
    did: options.routingIdentity?.did,
    requestId: options.requestId,
    sceneKey: scene,
  };
  if (!sensitive(error) || !isHistory(scene, text)) {
    void counters?.record("failed");
    logger?.error("chat_compaction.failed", {
      ...meta,
      code: error instanceof ApplicationError ? error.code : "unknown",
    });
    throw error;
  }
  const tail = trimHistory(text);
  void counters?.record("hardTrim");
  logger?.error("chat_compaction.hard_trim", { ...meta, before: text.length, after: tail.length });
  try {
    if (!tail.trim()) throw error;
    // Never pass a blocked tail through as a successful summary.
    const result = await safety?.assertUserInputAllowed({
      appId: meta.appId,
      userId: meta.uid,
      did: meta.did,
      requestId: meta.requestId,
      taskType: scene,
      text: tail,
    });
    if (result?.layer === "failed_open") throw error;
    options.signal?.throwIfAborted();
    return tail;
  } catch (failure) {
    void counters?.record("failed");
    logger?.error("chat_compaction.failed", { ...meta, stage: "tail" });
    throw failure;
  }
}

export class CompactionRecovery {
  constructor(
    private readonly safety?: Safety,
    private readonly logger?: StructuredLogger,
    private readonly counters?: CompactionCounters,
  ) {}

  async complete(
    body: Record<string, unknown>,
    options: RecoveryOptions,
    run: (messages?: LLMMessage[]) => Promise<AiNovelChatResponse>,
  ): Promise<AiNovelChatResponse> {
    const sceneKey = requireSceneKey(body);
    if (sceneKey !== "chat_compaction") return run();
    const messages = normalizeMessages(body.messages);
    try {
      return await run(messages);
    } catch (error) {
      const content = await recoverHistory(
        error,
        sceneKey,
        messages,
        options,
        this.safety,
        this.logger,
        this.counters,
      );
      return {
        sceneKey,
        completion: {
          sceneRouteKey: sceneKey,
          provider: "local",
          providerModel: "history-tail",
          content,
          finishReason: "stop",
        },
      };
    }
  }

  async *stream(
    body: Record<string, unknown>,
    options: RecoveryOptions,
    run: (messages?: LLMMessage[]) => AsyncIterable<AiNovelChatStreamChunk>,
  ): AsyncIterable<AiNovelChatStreamChunk> {
    const sceneKey = requireSceneKey(body);
    if (sceneKey !== "chat_compaction") {
      yield* run();
      return;
    }
    const messages = normalizeMessages(body.messages);
    // Do not mix partial model text with a replacement summary.
    const chunks: AiNovelChatStreamChunk[] = [];
    try {
      for await (const chunk of run(messages)) chunks.push(chunk);
    } catch (error) {
      const content = await recoverHistory(
        error,
        sceneKey,
        messages,
        options,
        this.safety,
        this.logger,
        this.counters,
      );
      yield { type: "content_delta", text: content };
      yield { type: "done", completion: { sceneRouteKey: sceneKey, content, finishReason: "stop" } };
      return;
    }
    yield* chunks;
  }
}
