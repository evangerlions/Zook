export interface BillingPlanStorage {
  totalBytes: number;
  maxFileBytes: number;
  maxFiles: number;
  maxVersions: number;
  maxModules: number;
  githubStorage: boolean;
  cloudStorage: boolean;
  urlImport: boolean;
  marketplace: boolean;
}

export interface BillingPlan {
  id: "basic" | "premium" | "professional" | "enterprise";
  name: string;
  priceMonthly: number;
  priceYearly: number;
  storage: BillingPlanStorage;
  features: string[];
  apiCallsLimit: number;
  syncFrequency: string;
  marketplaceDownloadsLimit: number;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const BILLING_PLANS: Record<BillingPlan["id"], BillingPlan> = {
  basic: {
    id: "basic",
    name: "免费版",
    priceMonthly: 0,
    priceYearly: 0,
    storage: {
      totalBytes: 500 * MB,
      maxFileBytes: 10 * MB,
      maxFiles: 1000,
      maxVersions: 100,
      maxModules: 20,
      githubStorage: true,
      cloudStorage: false,
      urlImport: false,
      marketplace: false,
    },
    features: ["基础学习模块", "GitHub 存储", "版本历史"],
    apiCallsLimit: 100,
    syncFrequency: "manual",
    marketplaceDownloadsLimit: 0,
  },
  premium: {
    id: "premium",
    name: "高级版",
    priceMonthly: 29,
    priceYearly: 278,
    storage: {
      totalBytes: 5 * GB,
      maxFileBytes: 100 * MB,
      maxFiles: 10000,
      maxVersions: 1000,
      maxModules: 100,
      githubStorage: true,
      cloudStorage: true,
      urlImport: true,
      marketplace: true,
    },
    features: ["高级版全部功能", "云端存储", "URL 导入", "内容市场", "优先支持"],
    apiCallsLimit: 1000,
    syncFrequency: "hourly",
    marketplaceDownloadsLimit: 100,
  },
  professional: {
    id: "professional",
    name: "专业版",
    priceMonthly: 99,
    priceYearly: 950,
    storage: {
      totalBytes: 50 * GB,
      maxFileBytes: 500 * MB,
      maxFiles: 100000,
      maxVersions: -1,
      maxModules: -1,
      githubStorage: true,
      cloudStorage: true,
      urlImport: true,
      marketplace: true,
    },
    features: ["专业版全部功能", "无限存储", "无限版本", "专属支持", "API 访问"],
    apiCallsLimit: 10000,
    syncFrequency: "realtime",
    marketplaceDownloadsLimit: -1,
  },
  enterprise: {
    id: "enterprise",
    name: "企业版",
    priceMonthly: 0,
    priceYearly: 0,
    storage: {
      totalBytes: -1,
      maxFileBytes: -1,
      maxFiles: -1,
      maxVersions: -1,
      maxModules: -1,
      githubStorage: true,
      cloudStorage: true,
      urlImport: true,
      marketplace: true,
    },
    features: ["企业级功能", "私有部署", "SLA 保障", "专属客户经理"],
    apiCallsLimit: -1,
    syncFrequency: "realtime",
    marketplaceDownloadsLimit: -1,
  },
};

export function planFor(planId: string | undefined | null): BillingPlan {
  return BILLING_PLANS[(planId ?? "basic") as BillingPlan["id"]] ?? BILLING_PLANS.basic;
}
