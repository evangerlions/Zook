import { RightOutlined } from "@ant-design/icons";
import { Avatar, Button, Dropdown, Select, type MenuProps } from "antd";
import { useMemo, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";

import { NoticeBanner } from "./notice-banner";
import { useAdminSession } from "../lib/admin-session";
import { loadSidebarCollapsed, saveSidebarCollapsed } from "../lib/storage";
import type { AdminAppSummary } from "../lib/types";

const SERVER_WORKSPACES = [
  { to: "/billing", label: "会员与支付", code: "BIL", description: "跨应用会员、支付记录与收入概览" },
  { to: "/apps", label: "应用", code: "APP", description: "管理项目空间与接入状态" },
  { to: "/auth-rate-limits", label: "Auth Limits", code: "ARL", description: "维护邮箱 / 短信验证码共用的公共风控阈值" },
  { to: "/mail", label: "邮件服务", code: "MAIL", description: "统一维护公共邮件配置" },
  { to: "/sms", label: "SMS", code: "SMS", description: "配置短信服务并查看发送状态" },
  { to: "/passwords", label: "PASSWORDS", code: "PWD", description: "维护公共密钥与密码项" },
  { to: "/content-safety", label: "Content Safety", code: "CSF", description: "配置用户输入内容安全与敏感词" },
  { to: "/getui-gy", label: "GeYan", code: "GY", description: "配置运营商一键登录能力" },
  { to: "/balance-accounts", label: "余额与预警", code: "BAL", description: "管理计费账号、余额与预警" },
  { to: "/llm", label: "LLM", code: "LLM", description: "配置模型、路由与监控能力" },
  { to: "/release-updates", label: "应用更新", code: "UPD", description: "维护各产品平台与商店的最新版本" },
];

const APP_WORKSPACES = [
  { to: "/ainovel-web-search", label: "联网搜索", code: "WEB", description: "配置 DeepSeek 搜索并查看调用状态" },
  { to: "/ainovel-invitations", label: "邀请码管理", code: "INV", description: "查看邀请统计和管理推广码" },
  { to: "/ainovel-credits", label: "创作点发放", code: "CRD", description: "发放独立创作点并查看记录" },
  { to: "/ainovel-usage", label: "付费与用量", code: "USG", description: "观察支付、创作点消耗与每周额度" },
  { to: "/ainovel-cloud-sync", label: "云同步存储", code: "SYN", description: "查看云端作品、存储增长和同步健康度" },
  { to: "/config", label: "配置", code: "CFG", description: "编辑当前 App 的 JSON 配置" },
  { to: "/ai-routing", label: "AI Model", code: "AIM", description: "配置 AINovel 文本模型权重" },
  { to: "/feedback", label: "反馈", code: "FDB", description: "查看和回复橘子写作用户反馈" },
  { to: "/conversation-records", label: "对话追踪", code: "TRC", description: "local/dev 查看具体会话与上下文" },
  { to: "/conversation-history", label: "历史聊天", code: "HST", description: "查询已完成的用户聊天记录" },
  { to: "/remote-log-pull", label: "Remote Log Pull", code: "RLP", description: "管理当前 App 的日志回捞设置与任务" },
  { to: "/frogsleep", label: "Sleep 运营", code: "SLP", description: "查看账号、邀请、方向授权与通知投递" },
  { to: "/lighttick", label: "LightTick Ops", code: "LTK", description: "查看 LightTick 功能、AI 场景与隐私安全指标" },
  { to: "/bodylog", label: "BodyLog 打卡", code: "BLG", description: "查看打卡数据、群组活跃度与习惯模板" },
  { to: "/bodylog/retention", label: "留存与邀请", code: "RET", description: "核对邀请账本、成熟留存和实验准备" },
  { to: "/bodylog/records", label: "打卡记录", code: "REC", description: "查询用户级打卡记录" },
  { to: "/bodylog/groups", label: "群组监控", code: "GRP", description: "查看群组健康度与成员贡献" },
  { to: "/bodylog/habit-templates", label: "习惯模板", code: "TPL", description: "维护 BodyLog 习惯模板" },
];

function formatAdminVersion(rawVersion: string): string {
  const normalized = rawVersion.trim();
  if (!normalized) {
    return "v0.1.0";
  }

  const semverMatch = normalized.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  if (semverMatch) {
    return `v${semverMatch[0]}`;
  }

  const releaseMatch = normalized.match(/(\d{8}_\d{3}).*?-([0-9a-f]{6,8})(?:-|$)/i);
  if (releaseMatch) {
    return `${releaseMatch[1]} · ${releaseMatch[2].slice(0, 6)}`;
  }

  const shortHashMatch = normalized.match(/([0-9a-f]{6,8})(?:-|$)/i);
  if (shortHashMatch) {
    return shortHashMatch[1].slice(0, 6);
  }

  return normalized.length > 18 ? `${normalized.slice(0, 18)}…` : normalized;
}

function isAppProjectSpace(pathname: string) {
  return pathname === "/config"
    || pathname === "/ai-routing"
    || pathname === "/ainovel-web-search"
    || pathname === "/ainovel-usage"
    || pathname === "/ainovel-cloud-sync"
    || pathname === "/ainovel-invitations"
    || pathname === "/ainovel-credits"
    || pathname === "/feedback"
    || pathname === "/conversation-records"
    || pathname === "/conversation-history"
    || pathname === "/frogsleep"
    || pathname === "/lighttick"
    || pathname === "/bodylog"
    || pathname.startsWith("/bodylog/")
    || pathname === "/remote-log-pull"
    || pathname.startsWith("/remote-log-pull/");
}

function resolveAppWorkspaceTarget(pathname: string) {
  if (pathname.startsWith("/remote-log-pull/tasks/")) {
    return "/remote-log-pull";
  }

  return pathname;
}

function describeProjectSpace(app: AdminAppSummary | null, pathname: string) {
  if (!isAppProjectSpace(pathname)) {
    return {
      title: "Server",
      meta: "",
    };
  }

  return {
    title: app?.appName ?? "项目空间",
    meta: app?.appId ?? "未选择 App",
  };
}

export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => loadSidebarCollapsed());
  const {
    adminUser,
    apps,
    selectedAppId,
    setSelectedAppId,
    beginWorkspaceTransition,
    workspaceTransitionLabel,
    runtimeConfig,
    notice,
    clearNotice,
    logout,
  } = useAdminSession();

  const selectedApp = apps.find((item) => item.appId === selectedAppId) ?? apps[0] ?? null;
  const appProjectSpace = isAppProjectSpace(location.pathname);
  const currentProjectSpace = describeProjectSpace(selectedApp, location.pathname);
  const workspaceItems = appProjectSpace
    ? APP_WORKSPACES.filter((item) => item.to !== "/ai-routing" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/feedback" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/ainovel-invitations" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/ainovel-credits" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/ainovel-web-search" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/ainovel-usage" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/ainovel-cloud-sync" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/conversation-records" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/conversation-history" || selectedApp?.appId === "ai_novel")
      .filter((item) => item.to !== "/frogsleep" || selectedApp?.appId === "frogsleep")
      .filter((item) => item.to !== "/lighttick" || selectedApp?.appId === "lighttick")
      .filter((item) => !item.to.startsWith("/bodylog") || selectedApp?.appId === "bodylog")
    : SERVER_WORKSPACES;
  const currentProjectSpaceValue = appProjectSpace && selectedApp ? `app:${selectedApp.appId}` : "server";
  const projectSpaceOptions = useMemo(
    () => [
      { label: "Server", value: "server" },
      ...apps.map((item) => ({
        label: `${item.appName} · ${item.appId}`,
        value: `app:${item.appId}`,
      })),
    ],
    [apps],
  );
  const userMenuItems: MenuProps["items"] = [
    {
      key: "logout",
      label: "退出登录",
    },
  ];
  const userInitial = adminUser.trim().slice(0, 1).toUpperCase() || "A";
  const adminVersion = formatAdminVersion(runtimeConfig.version);

  function handleToggleSidebar() {
    setSidebarCollapsed((current) => {
      const nextValue = !current;
      saveSidebarCollapsed(nextValue);
      return nextValue;
    });
  }

  function openServerSpace() {
    if (location.pathname === "/apps") {
      return;
    }

    beginWorkspaceTransition("正在切换到 Server 工作区");
    void navigate("/apps");
  }

  function openAppSpace(app: AdminAppSummary) {
    if (appProjectSpace && selectedAppId === app.appId) {
      return;
    }

    beginWorkspaceTransition(`正在切换到 ${app.appName}`);
    setSelectedAppId(app.appId);
    void navigate(appProjectSpace ? resolveAppWorkspaceTarget(location.pathname) : "/config");
  }

  function handleProjectSpaceChange(value: string) {
    if (value === "server") {
      openServerSpace();
      return;
    }

    const appId = value.replace(/^app:/, "");
    const app = apps.find((item) => item.appId === appId);
    if (app) {
      openAppSpace(app);
    }
  }

  return (
    <div className={`console-shell${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}>
      <aside className={`sidebar${sidebarCollapsed ? " is-collapsed" : ""}`}>
        <div className="sidebar-head">
          <div className="brand-block">
            <span>Control Room</span>
            <strong>{runtimeConfig.brandName}</strong>
          </div>
          <Button
            aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? "展开工作区侧栏" : "折叠工作区侧栏"}
            className="sidebar-toggle"
            onClick={handleToggleSidebar}
            type="text"
          >
            {sidebarCollapsed ? <RightOutlined aria-hidden="true" /> : <span aria-hidden="true">«</span>}
            <span>{sidebarCollapsed ? "展开" : "折叠"}</span>
          </Button>
        </div>

        <div className="workspace-panel">
          <span>工作区</span>
          <strong>{currentProjectSpace.title}</strong>
          {currentProjectSpace.meta ? <small>{currentProjectSpace.meta}</small> : null}
        </div>

        <nav className="sidebar-nav" aria-label="工作区导航">
          {workspaceItems.map((item) => (
            <NavLink
              className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}
              end
              key={item.to}
              title={`${item.label} · ${item.description}`}
              to={item.to}
            >
              <span aria-hidden="true" className="nav-code">
                {item.code}
              </span>
              <span className="nav-copy">
                <strong>{item.label}</strong>
                <small>{item.description}</small>
              </span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span>版本</span>
          <strong>{adminVersion}</strong>
        </div>
      </aside>

      <div className="console-main">
        <header className="topbar">
          <div className="topbar-primary">
            <div className="topbar-select-group">
              <span className="topbar-label">项目空间</span>
              <Select
                aria-label="项目空间"
                className="project-space-select"
                onChange={handleProjectSpaceChange}
                options={projectSpaceOptions}
                popupMatchSelectWidth={false}
                size="middle"
                value={currentProjectSpaceValue}
              />
            </div>
          </div>

          <div className="topbar-links">
            <a href={runtimeConfig.analyticsUrl} rel="noreferrer" target="_blank">
              Analytics
            </a>
            <a href={runtimeConfig.logsUrl} rel="noreferrer" target="_blank">
              Logs
            </a>
            <Dropdown
              arrow
              menu={{
                items: userMenuItems,
                onClick: ({ key }) => {
                  if (key === "logout") {
                    void logout();
                  }
                },
              }}
              placement="bottomRight"
              trigger={["click"]}
            >
              <Button aria-label="打开用户菜单" className="user-menu-trigger" shape="circle" type="text">
                <Avatar className="user-avatar" size={36}>
                  {userInitial}
                </Avatar>
              </Button>
            </Dropdown>
          </div>
        </header>

        <main className={`page-shell${location.pathname === "/frogsleep" ? " frogsleep-page-shell" : ""}${workspaceTransitionLabel ? " has-workspace-overlay" : ""}`}>
          <NoticeBanner notice={notice} onDismiss={clearNotice} />
          <Outlet />
          {workspaceTransitionLabel ? (
            <div aria-live="polite" className="workspace-transition-overlay" role="status">
              <div className="workspace-transition-panel">
                <span aria-hidden="true" className="workspace-transition-spinner" />
                <strong>正在切换工作区</strong>
                <p>{workspaceTransitionLabel}</p>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
