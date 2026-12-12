import type { LightTickOwner } from "../lighttick.types.ts";
import { LearningRouteService } from "../learning/learning-route.service.ts";
import { digest, fail, integer, keys } from "../learning/native-learning.validation.ts";
import type { GitHubService } from "./github.service.ts";
import type { ManagedGiteeSettings } from "./managed-gitee-settings.ts";

const maxMarkdownBytes = 1024 * 1024;

export async function archiveCourseInManagedRepository(
  owner: LightTickOwner, id: string, body: Record<string, unknown>,
  settings: ManagedGiteeSettings, personal: GitHubService, routes: LearningRouteService,
  authorize: () => Promise<void>,
) {
  keys(body, ["route_revision", "repository_revision", "consent"]);
  const routeRevision = integer(body.route_revision, 1, 2147483647);
  const repositoryRevision = integer(body.repository_revision, 1, 2147483647);
  if (body.consent !== true) fail(422, "请先确认将课程存档到平台 Gitee 仓库。");

  const assertDefault = async () => {
    await authorize();
    if ((await personal.summary(owner)).mode !== "default")
      fail(409, "账号的仓库选择已变化，请刷新后重试。");
  };
  await assertDefault();
  const target = await settings.target(repositoryRevision);
  const markdown = await routes.repo.transaction(owner, async () => {
    await routes.access(owner);
    const route = await routes.require(owner, id);
    if (!route.publishedVersion || route.status === "archived" || route.revision !== routeRevision)
      fail(409, "课程已变化，请重新核对发布版本。");
    const version = await routes.repo.learningRoutes.getLearningRouteVersion(owner, id, route.publishedVersion);
    if (!version) fail(404, "课程发布版本不存在。");

    const links = await routes.repo.learningRoutes.listRouteLessonLinks(owner, id);
    const byNumber = new Map(links.map(link => [link.number, link.lessonId]));
    const parts = [
      "# " + version.brief.title,
      "## 学习目标\n\n" + version.brief.goal,
      ...(version.document.prerequisites ? ["## 先修要求\n\n" + version.document.prerequisites] : []),
      "## 课程目录\n\n" + version.document.lessons.map(lesson => `${lesson.number}. ${lesson.topic}`).join("\n"),
    ];
    let bytes = parts.reduce((total, part) => total + Buffer.byteLength(part) + 2, 0);
    for (const spec of version.document.lessons) {
      const lessonId = byNumber.get(spec.number);
      if (!lessonId) continue;
      const lesson = await routes.repo.getNativeLesson(owner, lessonId);
      if (!lesson?.publishedVersion || lesson.archived) fail(409, "有已关联课节的发布版本不可用。");
      const publication = await routes.repo.getLessonPublication(owner, lessonId, lesson.publishedVersion);
      if (!publication) fail(409, "有已关联课节的发布版本不可用。");
      const section = `## ${spec.number}. ${spec.topic}\n\n${publication.content}` +
        (publication.references ? "\n\n### 参考资料\n\n" + publication.references : "");
      bytes += Buffer.byteLength(section) + 2;
      if (bytes > maxMarkdownBytes) fail(413, "课程 Markdown 超过 1 MiB。");
      parts.push(section);
    }
    if (bytes > maxMarkdownBytes) fail(413, "课程 Markdown 超过 1 MiB。");
    return parts.join("\n\n") + "\n";
  });

  const path = `lighttick/courses/${digest([owner, id]).slice(0, 32)}/${digest(markdown)}.md`;
  await settings.client.archive(target, path, markdown, async () => {
    await assertDefault();
    await routes.access(owner);
    if ((await routes.require(owner, id)).revision !== routeRevision ||
        (await settings.summary()).revision !== repositoryRevision)
      fail(409, "课程或默认仓库已变化，请刷新后重试。");
  });
  return { archived: true };
}
