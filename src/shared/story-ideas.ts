import { defaultAiNovelKickoffRecommendedPrompts as defaults } from "./ai-novel-kickoff-prompt-defaults.ts";

export const artworkIds: readonly string[] = [
  "blue_gray_echo",
  "clay",
  "copper_light_fracture",
  "cover_a",
  "cover_b",
  "crane",
  "indigo",
  "ink_blue_orbit",
  "jade",
  "lighthouse",
  "mist_white_fold",
  "old_deep_sea_compass",
  "old_dusty_rose_glow",
  "old_fog_gray_line",
  "old_frost_blue_grid",
  "old_green_ink_mist",
  "old_pale_gold_fold",
  "old_pine_prompt_pages",
  "old_rice_paper_ink",
  "old_shadow_eclipse",
  "old_silver_moon_blade",
  "old_warm_brown_fold",
  "plum",
  "red_sail",
  "train",
  "warm_sand_pages",
];

export type StoryIdea = { backgroundId?: string; genre: string; prompt: string };
export type StoryLocale = keyof typeof defaults;
export const storyLocales = Object.keys(defaults) as StoryLocale[];
// Labels correspond to the reviewed seed prompts only. Custom text never inherits a genre by position.
const labels: Record<StoryLocale, string> = {
  "en-US": "Fantasy|Rebirth|Urban fantasy|Mystery|Slice of life|Adventure|Historical fiction|Cyberpunk|Supernatural|Survival",
  "zh-CN": "玄幻|重生|都市异能|悬疑|日常|冒险|古风权谋|赛博朋克|校园异闻|末世",
  "zh-TW": "玄幻|重生|都市異能|懸疑|日常|冒險|古代權謀|賽博龐克|校園怪談|末世",
  "ja-JP": "ファンタジー|転生|現代異能|ミステリー|日常|冒険|歴史|サイバーパンク|学園怪談|サバイバル",
  "es-ES": "Fantasía|Renacimiento|Fantasía urbana|Misterio|Vida cotidiana|Aventura|Histórica|Ciberpunk|Sobrenatural|Supervivencia",
  "pt-BR": "Fantasia|Renascimento|Fantasia urbana|Mistério|Cotidiano|Aventura|Ficção histórica|Cyberpunk|Sobrenatural|Sobrevivência",
  "ko-KR": "판타지|환생|현대 판타지|미스터리|일상|모험|역사|사이버펑크|학교 괴담|생존",
  "de-DE": "Fantasy|Wiedergeburt|Urban Fantasy|Mystery|Alltag|Abenteuer|Historischer Roman|Cyberpunk|Übernatürliches|Survival",
  "fr-FR": "Fantasy|Renaissance|Fantasy urbaine|Mystère|Vie quotidienne|Aventure|Roman historique|Cyberpunk|Surnaturel|Survie",
  "hi-IN": "फ़ैंटेसी|पुनर्जन्म|शहरी फ़ैंटेसी|रहस्य|रोज़मर्रा की ज़िंदगी|रोमांच|ऐतिहासिक कथा|साइबरपंक|अलौकिक|अस्तित्व की लड़ाई",
  "id-ID": "Fantasi|Reinkarnasi|Fantasi urban|Misteri|Keseharian|Petualangan|Fiksi sejarah|Cyberpunk|Supranatural|Bertahan hidup",
  "it-IT": "Fantasy|Rinascita|Fantasy urbano|Mistero|Vita quotidiana|Avventura|Romanzo storico|Cyberpunk|Soprannaturale|Sopravvivenza",
  "tr-TR": "Fantastik|Yeniden doğuş|Kent fantezisi|Gizem|Günlük yaşam|Macera|Tarihî kurgu|Siberpunk|Doğaüstü|Hayatta kalma",
  "vi-VN": "Huyền ảo|Trọng sinh|Đô thị dị năng|Bí ẩn|Đời thường|Phiêu lưu|Lịch sử|Cyberpunk|Siêu nhiên|Sinh tồn",
  "th-TH": "แฟนตาซี|เกิดใหม่|แฟนตาซีเมือง|ลึกลับ|ชีวิตประจำวัน|ผจญภัย|อิงประวัติศาสตร์|ไซเบอร์พังก์|เหนือธรรมชาติ|เอาชีวิตรอด",
  "pl-PL": "Fantasy|Odrodzenie|Urban fantasy|Tajemnica|Codzienność|Przygoda|Powieść historyczna|Cyberpunk|Zjawiska paranormalne|Przetrwanie",
  "nl-NL": "Fantasy|Wedergeboorte|Urban fantasy|Mysterie|Dagelijks leven|Avontuur|Historische fictie|Cyberpunk|Bovennatuurlijk|Overleven",
  "sv-SE": "Fantasy|Återfödelse|Urban fantasy|Mysterium|Vardag|Äventyr|Historisk fiktion|Cyberpunk|Övernaturligt|Överlevnad",
  "bn-BD": "ফ্যান্টাসি|পুনর্জন্ম|নগর ফ্যান্টাসি|রহস্য|দৈনন্দিন জীবন|অভিযান|ঐতিহাসিক কাহিনি|সাইবারপাঙ্ক|অতিপ্রাকৃত|বেঁচে থাকা",
  "sw-KE": "Fantasia|Kuzaliwa upya|Fantasia ya mjini|Fumbo|Maisha ya kila siku|Jasura|Hadithi ya kihistoria|Cyberpunk|Miujiza|Kunusurika",
};

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function invalidRow(value: unknown): number | undefined {
  if (!Array.isArray(value) || !value.length) return 1;
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!record(item) || typeof item.genre !== "string" || typeof item.prompt !== "string") return index + 1;
    if (item.backgroundId !== undefined && (typeof item.backgroundId !== "string" || !artworkIds.includes(item.backgroundId))) return index + 1;
    const text = item.prompt.trim();
    if (!text || seen.has(text)) return index + 1;
    seen.add(text);
  }
}

export function validIdeas(value: unknown): value is StoryIdea[] {
  return invalidRow(value) === undefined;
}

export function storyIdeasError(config: unknown) {
  if (!record(config) || !record(config.kickoff)) return;
  const pool = config.kickoff.bookCoverIds;
  if (pool !== undefined && (!Array.isArray(pool) || !pool.length ||
    new Set(pool).size !== pool.length || pool.some(id => !artworkIds.includes(id)))) {
    return {locale: "bookCoverIds", row: 0};
  }
  const value = config.kickoff.storyIdeasI18n;
  if (value === undefined) return;
  if (!record(value)) return {locale: "", row: 0};
  for (const [locale, rows] of Object.entries(value)) {
    if (!storyLocales.includes(locale as StoryLocale)) return {locale, row: 0};
    const row = invalidRow(rows);
    if (row) return {locale, row};
  }
}

export function storyIdeas(kickoff: unknown, locale: StoryLocale): StoryIdea[] {
  const data = record(kickoff) ? kickoff : {};
  const overrides = record(data.storyIdeasI18n) && data.storyIdeasI18n[locale];
  if (validIdeas(overrides)) return overrides.map(({genre, prompt, ...other}) => ({...(other.backgroundId ? {backgroundId: other.backgroundId} : {}), genre: genre.trim(), prompt: prompt.trim()}));
  const localized = record(data.recommendedPromptsI18n) ? data.recommendedPromptsI18n[locale] : undefined;
  const old = localized ?? (locale === "zh-CN" ? data.recommendedPrompts : undefined);
  const seed: readonly string[] = defaults[locale];
  const prompts = Array.isArray(old) && old.length && old.every(p => typeof p === "string" && p.trim()) ? old : seed;
  const genres = labels[locale].split("|");
  return prompts.map((prompt: string) => ({prompt, genre: genres[seed.indexOf(prompt)] ?? ""}));
}
