import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const ONLY_COMPETITOR = String(process.env.ONLY_COMPETITOR || '').trim();
const WATCHLIST_PATH = path.resolve('./config/watchlist.json');
const PUBLIC_DIR = path.resolve('./public');
const COMPETITORS_PATH = path.join(PUBLIC_DIR, 'competitors.json');
const TOURS_PATH = path.join(PUBLIC_DIR, 'tours.json');

const MAX_ITEMS = 100;
const MAX_SUGGESTIONS = 60;
const WAVE_SIZE = 3;
const WAVE_PAUSE_MS = 1200;
const MAX_RETRIES = 4;

const IMAGE_EXT_REGEX = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico)(?:[?#]|$)/i;

const SIGNAL_TYPES = new Set([
  'Press',
  'Website/Blog',
  'New Product',
  'Social/Announcement',
  'Partnership/Consortia',
  'Leadership/Hiring',
  'Awards/Sustainability'
]);

const TOUR_THEMES = new Set([
  'Wine',
  'Food & Culinary',
  'Culture & Heritage',
  'Wine, Food & Culture'
]);

const KNOWN_REGIONS = [
  'Porto/North',
  'Douro',
  'Lisbon',
  'Alentejo/Comporta',
  'Algarve',
  'Madeira',
  'Azores',
  'Portugal (Nationwide)'
];

if (!process.env.GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY environment variable.');
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeKey(str) {
  return String(str || '')
    .replace(/&/g, ' and ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeId(prefix, seed) {
  const slug = normalizeKey(seed).replace(/\s+/g, '-').slice(0, 36) || 'item';
  const hash = crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 8);
  return `${prefix}-${slug}-${hash}`;
}

function isImageUrl(url) {
  return IMAGE_EXT_REGEX.test(String(url || ''));
}

function sanitizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

function sanitizePageUrl(raw) {
  const cleaned = sanitizeUrl(raw);
  if (!cleaned || isImageUrl(cleaned)) return '';
  return cleaned;
}

function normalizeDate(raw, fallbackDate) {
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return raw.trim();
  }
  return fallbackDate;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`Could not parse ${filePath}, using fallback:`, err.message);
    return fallback;
  }
}

function loadWatchlist() {
  const raw = readJsonSafe(WATCHLIST_PATH, { competitors: [] });
  const list = Array.isArray(raw) ? raw : raw.competitors;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`Watchlist at ${WATCHLIST_PATH} is empty or invalid.`);
  }
  const seen = new Set();
  const clean = [];
  for (const name of list) {
    const trimmed = String(name || '').trim();
    const key = normalizeKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    clean.push(trimmed);
  }
  return clean;
}

function extractText(response) {
  if (typeof response?.text === 'string' && response.text.trim()) {
    return response.text;
  }
  const parts = response?.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || '').join('\n').trim();
}

function extractGroundingInfo(response) {
  const meta = response?.candidates?.[0]?.groundingMetadata || {};
  const chunks = Array.isArray(meta.groundingChunks) ? meta.groundingChunks : [];
  const queries = Array.isArray(meta.webSearchQueries) ? meta.webSearchQueries : [];
  const urls = chunks
    .map((c) => ({
      title: String(c?.web?.title || '').trim(),
      uri: sanitizePageUrl(c?.web?.uri || '')
    }))
    .filter((c) => c.uri);
  return { queriesCount: queries.length, urls };
}

function extractJsonArray(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  let text = rawText.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    text = fenced[1].trim();
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    return [];
  } catch {
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start !== -1 && end > start) {
      try {
        const sliced = JSON.parse(text.slice(start, end + 1));
        return Array.isArray(sliced) ? sliced : [];
      } catch {
        return [];
      }
    }
    return [];
  }
}

function isRetryableError(err) {
  const status = Number(err?.status || err?.code || 0);
  if (status === 429 || status === 503 || status === 500 || status === 504) return true;
  const msg = String(err?.message || '').toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('OVERLOADED')
  );
}

async function callGeminiGrounded(label, prompt) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }]
        }
      });

      const grounding = extractGroundingInfo(response);
      const rawText = extractText(response);
      const items = extractJsonArray(rawText);

      console.log(
        `[${label}] parsed=${items.length} groundingUrls=${grounding.urls.length} searchQueries=${grounding.queriesCount}`
      );
      return { items, groundingUrls: grounding.urls };
    } catch (err) {
      if (isRetryableError(err) && attempt < MAX_RETRIES) {
        const delayMs = 3000 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 1500);
        console.warn(
          `[${label}] attempt ${attempt}/${MAX_RETRIES} failed (${err.message}). Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
        continue;
      }
      console.error(`[${label}] failed permanently:`, err.message);
      throw err;
    }
  }
  return { items: [], groundingUrls: [] };
}

async function runInWaves(tasks, waveSize = WAVE_SIZE) {
  const settled = [];
  for (let i = 0; i < tasks.length; i += waveSize) {
    const wave = tasks.slice(i, i + waveSize);
    const results = await Promise.allSettled(wave.map((fn) => fn()));
    settled.push(...results);
    if (i + waveSize < tasks.length) {
      await sleep(WAVE_PAUSE_MS);
    }
  }
  return settled;
}

function buildCompetitorPrompt(competitor, todayStr, year) {
  return `You are a competitive intelligence analyst for Patamar Select, a boutique luxury Portugal DMC.
Search the web thoroughly for ANY online news, updates, or public activity published by or about the luxury travel operator/DMC: "${competitor}" (Portugal / Iberia travel context).

Look across all public web sources:
- Their own website newsroom, blog posts, press releases, or newly launched itineraries/experiences
- Trade or consumer press mentions, features, and interviews
- Public LinkedIn, Instagram, Facebook, or industry forum posts/announcements indexed on the web
- Partnerships, consortia news (Virtuoso, Signature, Travel Leaders, Serandipians, Amex, Forbes Travel Guide, etc.)
- Leadership changes, hiring, office openings, awards, or sustainability certifications

Today's date is ${todayStr}. Prioritize updates from the last 30 to 60 days in ${year} (or the most recent notable ${year} online updates if nothing newer exists). Do NOT invent facts, URLs, or dates. Only include items backed by search results you found. Keep each item in its ORIGINAL language (EN or PT).

CRITICAL URL RULE: "source_url" MUST be a real webpage URL (article, blog post, press release, social post, or company webpage). NEVER return an image file URL ending in .png, .jpg, .jpeg, .webp, .gif, or .svg.

Return ONLY a valid JSON array (no markdown fences, no commentary) using this exact schema:
[
  {
    "competitor": "${competitor}",
    "lang": "EN",
    "signal_type": "Press",
    "published_date": "${todayStr}",
    "title": "Concise factual headline",
    "summary": "Exactly 2 sentences summarizing what they posted or announced and the competitive takeaway for Patamar Select.",
    "source_name": "Publisher, platform, or site name",
    "source_url": "https://direct-webpage-url-from-search-results"
  }
]

Allowed signal_type values: "Press", "Website/Blog", "New Product", "Social/Announcement", "Partnership/Consortia", "Leadership/Hiring", "Awards/Sustainability".
Allowed lang values: "EN", "PT".
Aim for 0 to 4 high-signal items. If no verifiable online updates are found for "${competitor}", return [].`;
}

function buildSuggestedCompetitorsPrompt(watchlist, todayStr, year) {
  return `You are a competitive intelligence analyst for Patamar Select, a boutique luxury Portugal DMC specializing in high-end wine, food, culture, and sustainable tailor-made travel (working with advisors in Virtuoso, Signature, Travel Leaders, Amex, and Serandipians).

Search the web in ${year} (today is ${todayStr}) to discover 4 to 6 notable luxury Portugal DMCs or high-end bespoke Portugal tour operators that are NOT on our current watchlist.

Current watchlist to EXCLUDE:
${watchlist.map((name) => `- ${name}`).join('\n')}

Only include real, verifiable companies with an active Portugal luxury footprint. Do NOT invent URLs or return image URLs.
Return ONLY a valid JSON array (no markdown fences, no commentary) using this exact schema:
[
  {
    "name": "Company Name",
    "website": "https://official-company-website",
    "positioning": "1-sentence summary of why they compete with Patamar Select (consortia ties, luxury wine/food/culture focus, Portugal footprint).",
    "source_url": "https://url-where-discovered-or-official-site"
  }
]
If none can be verified, return [].`;
}

function buildTourQueries(todayStr, year) {
  return [
    {
      label: 'tours-wine',
      themeHint: 'Wine',
      focus: 'luxury wine-focused Portugal tours (Douro Valley, Alentejo, Vinho Verde, Porto cellars, private winemaker tastings)'
    },
    {
      label: 'tours-food',
      themeHint: 'Food & Culinary',
      focus: 'luxury culinary and foodie Portugal tours (Michelin dining, chefs tables, Lisbon/Porto/Alentejo gastronomy)'
    },
    {
      label: 'tours-culture',
      themeHint: 'Culture & Heritage',
      focus: 'luxury cultural, art, architecture, and heritage Portugal small-group or private tours (Lisbon, Sintra, Porto, Alentejo, Evora)'
    },
    {
      label: 'tours-combo',
      themeHint: 'Wine, Food & Culture',
      focus: 'multi-region luxury Portugal wine, food, and culture itineraries offered by international or boutique tour operators'
    }
  ].map((q) => ({
    label: q.label,
    prompt: `You are a luxury travel product researcher for Patamar Select (a boutique Portugal DMC).
Today is ${todayStr} (${year}). Search the web for newly listed or actively promoted ${q.focus} priced around $4,000 USD / EUR 4,000 or higher per person for roughly a week (around 5 to 10 days, roughly $600+ / EUR 550+ per person per day, flexible range or higher).

Only include REAL tours with verified operator names, pages, and published or clearly listed pricing from your search results. Do NOT invent prices or URLs. Never return image file URLs.

Return ONLY a valid JSON array (no markdown fences, no commentary) using this exact schema:
[
  {
    "operator": "Company / Tour Operator Name",
    "title": "Exact Tour Name",
    "theme": "${q.themeHint}",
    "regions": ["Douro", "Lisbon"],
    "duration_days": 7,
    "price_pp_display": "e.g., $4,850 pp or EUR 4,200 pp",
    "estimated_pp_usd": 4850,
    "summary": "2-sentence breakdown of standout inclusions, lodging tier, or positioning.",
    "source_url": "https://direct-tour-page-url"
  }
]

Allowed theme values: "Wine", "Food & Culinary", "Culture & Heritage", "Wine, Food & Culture".
Preferred region labels: ${KNOWN_REGIONS.join(', ')}.
Return 3 to 5 strong matches, or [] if none can be verified with clear pricing and URLs.`
  }));
}

function coerceTourNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val === 'string') {
    const cleaned = val.replace(/[^0-9.]/g, '');
    const parsed = parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return null;
}

function isReasonableLuxuryTour(item) {
  const days = item.duration_days;
  const price = item.estimated_pp_usd;
  if (!item.operator || !item.title || !item.source_url) return false;
  if (price === null) return true;
  if (price >= 3200) return true;
  if (days && days > 0 && price / days >= 500) return true;
  return false;
}

function fallbackUrlFromGrounding(groundingUrls, indexHint = 0) {
  if (!Array.isArray(groundingUrls) || groundingUrls.length === 0) return '';
  return groundingUrls[indexHint]?.uri || groundingUrls[0]?.uri || '';
}

async function runCompetitorsPipeline(watchlist, todayStr, year, nowIso, onlyCompetitor = '') {
  const existing = readJsonSafe(COMPETITORS_PATH, {
    updated_at: nowIso,
    watchlist,
    items: [],
    suggested_competitors: []
  });

  const existingItems = Array.isArray(existing.items) ? existing.items : [];
  const existingSuggestions = Array.isArray(existing.suggested_competitors)
    ? existing.suggested_competitors
    : [];

  const watchlistKeys = new Set(watchlist.map(normalizeKey));
  let targetsToScan = watchlist;

  if (onlyCompetitor) {
    const targetKey = normalizeKey(onlyCompetitor);
    const matched = watchlist.find((n) => normalizeKey(n) === targetKey) || onlyCompetitor;
    targetsToScan = [matched];
    watchlistKeys.add(targetKey);
  }

  const competitorTasks = targetsToScan.map(
    (name) => () => callGeminiGrounded(`comp:${name}`, buildCompetitorPrompt(name, todayStr, year))
  );
  const compResults = await runInWaves(competitorTasks, WAVE_SIZE);

  const seenTitles = new Set(existingItems.map((i) => normalizeKey(i.title)));
  const freshItems = [];

  for (let i = 0; i < compResults.length; i++) {
    const res = compResults[i];
    if (res.status !== 'fulfilled') continue;
    const targetCompetitor = targetsToScan[i];
    const { items, groundingUrls } = res.value;

    items.forEach((raw, idx) => {
      const title = String(raw?.title || '').trim();
      const titleKey = normalizeKey(title);
      if (!titleKey || seenTitles.has(titleKey)) return;

      const sourceUrl = sanitizePageUrl(raw?.source_url) || fallbackUrlFromGrounding(groundingUrls, idx);
      if (!sourceUrl) return;

      seenTitles.add(titleKey);
      const signalType = SIGNAL_TYPES.has(raw?.signal_type) ? raw.signal_type : 'Press';
      const lang = String(raw?.lang || 'EN').toUpperCase() === 'PT' ? 'PT' : 'EN';

      freshItems.push({
        id: makeId('comp', `${targetCompetitor}-${title}`),
        competitor: targetCompetitor,
        lang,
        signal_type: signalType,
        published_date: normalizeDate(raw?.published_date, todayStr),
        title,
        summary: String(raw?.summary || '').trim(),
        source_name: String(raw?.source_name || targetCompetitor).trim(),
        source_url: sourceUrl,
        fetched_at: nowIso
      });
    });
  }

  const cleanedExistingSuggestions = existingSuggestions.filter(
    (s) => s?.name && !watchlistKeys.has(normalizeKey(s.name))
  );
  const mergedItems = [...freshItems, ...existingItems].slice(0, MAX_ITEMS);

  if (onlyCompetitor) {
    const output = {
      updated_at: nowIso,
      watchlist,
      items: mergedItems,
      suggested_competitors: cleanedExistingSuggestions.slice(0, MAX_SUGGESTIONS)
    };
    fs.writeFileSync(COMPETITORS_PATH, JSON.stringify(output, null, 2) + '\n');
    console.log(
      `competitors.json updated (single scan "${onlyCompetitor}"): +${freshItems.length} items (total ${mergedItems.length}), suggestions remaining=${output.suggested_competitors.length}`
    );
    return;
  }

  let freshSuggestions = [];
  try {
    const sugResult = await callGeminiGrounded(
      'suggested-competitors',
      buildSuggestedCompetitorsPrompt(watchlist, todayStr, year)
    );
    const seenNames = new Set([
      ...watchlistKeys,
      ...cleanedExistingSuggestions.map((s) => normalizeKey(s.name))
    ]);

    sugResult.items.forEach((raw, idx) => {
      const name = String(raw?.name || '').trim();
      const key = normalizeKey(name);
      if (!key || seenNames.has(key)) return;
      seenNames.add(key);

      const website = sanitizePageUrl(raw?.website);
      const sourceUrl =
        sanitizePageUrl(raw?.source_url) || website || fallbackUrlFromGrounding(sugResult.groundingUrls, idx);

      freshSuggestions.push({
        id: makeId('sug', name),
        name,
        website: website || sourceUrl,
        positioning: String(raw?.positioning || '').trim(),
        source_url: sourceUrl,
        discovered_at: nowIso
      });
    });

    const mergedSuggestions = [...freshSuggestions, ...cleanedExistingSuggestions].slice(0, MAX_SUGGESTIONS);
    const output = {
      updated_at: nowIso,
      watchlist,
      items: mergedItems,
      suggested_competitors: mergedSuggestions
    };

    fs.writeFileSync(COMPETITORS_PATH, JSON.stringify(output, null, 2) + '\n');
    console.log(
      `competitors.json updated: +${freshItems.length} items (total ${mergedItems.length}), +${freshSuggestions.length} suggestions (total ${mergedSuggestions.length})`
    );
  } catch (err) {
    const output = {
      updated_at: nowIso,
      watchlist,
      items: mergedItems,
      suggested_competitors: cleanedExistingSuggestions.slice(0, MAX_SUGGESTIONS)
    };
    fs.writeFileSync(COMPETITORS_PATH, JSON.stringify(output, null, 2) + '\n');
    console.warn(
      `competitors.json saved (+${freshItems.length} items), suggestion scan skipped due to error: ${err.message}`
    );
  }
}

async function runToursPipeline(todayStr, year, nowIso) {
  const existing = readJsonSafe(TOURS_PATH, {
    updated_at: nowIso,
    items: []
  });

  const existingItems = Array.isArray(existing.items) ? existing.items : [];
  const seenTours = new Set(existingItems.map((i) => normalizeKey(`${i.operator} ${i.title}`)));

  const queries = buildTourQueries(todayStr, year);
  const tourTasks = queries.map((q) => () => callGeminiGrounded(q.label, q.prompt));
  const tourResults = await runInWaves(tourTasks, WAVE_SIZE);

  const freshTours = [];

  for (const res of tourResults) {
    if (res.status !== 'fulfilled') continue;
    const { items, groundingUrls } = res.value;

    items.forEach((raw, idx) => {
      const operator = String(raw?.operator || '').trim();
      const title = String(raw?.title || '').trim();
      const dedupeKey = normalizeKey(`${operator} ${title}`);
      if (!operator || !title || !dedupeKey || seenTours.has(dedupeKey)) return;

      const sourceUrl = sanitizePageUrl(raw?.source_url) || fallbackUrlFromGrounding(groundingUrls, idx);
      const durationRaw = coerceTourNumber(raw?.duration_days);
      const durationDays = durationRaw && durationRaw > 0 && durationRaw <= 30 ? durationRaw : 7;
      const estimatedUsd = coerceTourNumber(raw?.estimated_pp_usd);

      const candidate = {
        id: makeId('tour', `${operator}-${title}`),
        operator,
        title,
        theme: TOUR_THEMES.has(raw?.theme) ? raw.theme : 'Wine, Food & Culture',
        regions: Array.isArray(raw?.regions)
          ? raw.regions.map((r) => String(r || '').trim()).filter(Boolean)
          : [],
        duration_days: durationDays,
        price_pp_display: String(raw?.price_pp_display || '').trim() || 'Inquire for pricing',
        estimated_pp_usd: estimatedUsd,
        summary: String(raw?.summary || '').trim(),
        source_url: sourceUrl,
        fetched_at: nowIso
      };

      if (!isReasonableLuxuryTour(candidate)) return;
      seenTours.add(dedupeKey);
      freshTours.push(candidate);
    });
  }

  const mergedTours = [...freshTours, ...existingItems].slice(0, MAX_ITEMS);
  const output = {
    updated_at: nowIso,
    items: mergedTours
  };

  fs.writeFileSync(TOURS_PATH, JSON.stringify(output, null, 2) + '\n');
  console.log(`tours.json updated: +${freshTours.length} tours (total ${mergedTours.length})`);
}

async function main() {
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  const now = new Date();
  const nowIso = now.toISOString();
  const todayStr = nowIso.slice(0, 10);
  const year = now.getUTCFullYear();

  const watchlist = loadWatchlist();

  if (ONLY_COMPETITOR) {
    const targetKey = normalizeKey(ONLY_COMPETITOR);
    if (!watchlist.some((n) => normalizeKey(n) === targetKey)) {
      watchlist.push(ONLY_COMPETITOR);
    }
    console.log(`Starting quick single-competitor scan for "${ONLY_COMPETITOR}" (${todayStr})...`);
    await runCompetitorsPipeline(watchlist, todayStr, year, nowIso, ONLY_COMPETITOR);
    console.log('Quick single-competitor scan completed.');
    return;
  }

  console.log(`Starting weekly intel scan for ${todayStr} (${watchlist.length} competitors)...`);
  await runCompetitorsPipeline(watchlist, todayStr, year, nowIso);
  await runToursPipeline(todayStr, year, nowIso);
  console.log('Weekly intel scan completed.');
}

main().catch((err) => {
  console.error('Fatal weekly intel error:', err);
  process.exit(1);
});
