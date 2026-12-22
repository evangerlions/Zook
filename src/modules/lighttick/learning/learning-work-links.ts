import type { LearningWork } from "./learning-work.types.ts";

/** 任务中心里可点击的结果/重试链接；路径沿用 `/grow/learning` 前缀，由 Web 端归一化到 `/plan/learning`。 */
export interface LearningWorkLink {
  path: string;
  label: string;
}

type LinkWork = Pick<LearningWork, "id" | "routeId" | "kind" | "status" | "input" | "adopted">;

/**
 * 任务成功后给任务中心的「看结果」链接。
 *
 * 大纲类草案在用户点「采纳」之前不会落成课程记录：只有 `route_draft` 且未采纳时课程 id 还是前端草稿 id，
 * 直接给 `?route=<id>` 会落到一条不存在的课程（任务中心点进去落空）。所以未采纳的 route_draft 指向
 * 草案采纳面板 `?outline_work=<workId>`，采纳后才指向课程详情。
 * `route_refine` 作用于已存在的课程，采纳/对比都在课程页完成，始终指向课程。
 */
export function learningWorkResultRef(w: LinkWork): LearningWorkLink | null {
  if (w.status !== "succeeded") return null;
  if (w.kind === "route_draft") {
    if (!w.adopted) return { path: `/grow/learning?outline_work=${w.id}`, label: "审阅课程大纲" };
    return { path: `/grow/learning?route=${w.routeId}`, label: "查看课程大纲" };
  }
  if (w.kind === "route_refine") {
    return { path: `/grow/learning?route=${w.routeId}`, label: "查看课程大纲" };
  }
  if (w.kind === "lesson_draft" && w.input?.number) {
    return { path: `/grow/learning?route=${w.routeId}&lesson=${w.input.number}`, label: "查看课节内容" };
  }
  return null;
}

/**
 * 任务失败后的「调整需求并重试」链接。
 *
 * 创建页的重试入口只靠 `input.brief` 回填表单；课节（lesson_draft）的输入不含 brief，
 * 落到创建页只会得到一张空白「创建课程」表单（课程已存在，也没有新建入口）。
 * 课节失败应回到该课程对应课次的内容生成面板（课程页 `?route=<id>&lesson=<n>`）。
 */
export function learningWorkRetryRef(w: LinkWork): LearningWorkLink | null {
  if (w.status !== "failed") return null;
  if (w.kind === "lesson_draft") {
    const lesson = w.input?.number ? `&lesson=${w.input.number}` : "";
    return { path: `/grow/learning?route=${w.routeId}${lesson}&retry=${w.id}`, label: "调整需求并重试" };
  }
  return { path: `/grow/learning?create=course&route=${w.routeId}&retry=${w.id}`, label: "调整需求并重试" };
}