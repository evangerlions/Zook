import type { AiNovelModelSelectionConfig } from "./types";

type Pool = AiNovelModelSelectionConfig["chat"]["default"];

// Transfer percentage points, preserving the order of existing routing buckets.
export function transferAutoTraffic(pool: Pool, from: string, to: string, points: number): Pool | null {
  const source = pool.find(item => item.modelKey === from);
  const delta = Math.round(points * 100);
  if (!source || !to || from === to || !Number.isFinite(points) || delta <= 0 ||
      delta / 100 !== points || delta > Math.round(source.weight * 100)) return null;

  const next = pool.map(item => {
    if (item.modelKey !== from && item.modelKey !== to) return item;
    const hundredths = Math.round(item.weight * 100) + (item.modelKey === from ? -delta : delta);
    return { ...item, weight: hundredths / 100 };
  });
  if (!next.some(item => item.modelKey === to)) next.push({ modelKey: to, weight: points });
  return next;
}
