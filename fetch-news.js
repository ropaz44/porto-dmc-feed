import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const FEED_PATH = './public/feed.json';

let existingItems = [];
if (fs.existsSync(FEED_PATH)) {
  try {
    const existing = JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
    existingItems = existing.items || [];
  } catch (e) {
    console.warn('Starting fresh feed.json');
  }
}

const todayStr = new Date().toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric'
});

const recentHeadlines = existingItems
  .slice(0, 70)
  .map(i => i.title || i.title_en)
  .join(' | ');

const SEARCH_WAVES = [
  {
    wave: 'Portugal Domestic Hospitality, Openings & Infrastructure',
    prompt: `
Today's date is ${todayStr}.
Search recent Portuguese news (published within the last 14 days, prioritizing this week) across outlets like Publituris, TNews, Ambitur, Turisver, New in Porto (newinporto.nit.pt), NiT, Time Out Porto & Lisboa, Boa Cama Boa Mesa (Expresso), Público Fugas, Observador Lifestyle, ECO, and Jornal de Negócios.

Cast a wide net across Portugal (equal balance across Porto/North, Douro, Lisbon, Comporta/Alentejo, Algarve, Madeira, and Azores) for:
1. New hotel openings, luxury/boutique renovations, Michelin Keys/stars, notable restaurant & bar openings, and exclusive cultural/wine/yacht experiences.
2. Aviation & route news: new flight routes, airline route suspensions/closures, airport/rail strikes, or infrastructure disruptions affecting travelers in Portugal (include budget airline route cuts/closures—those matter for connectivity).
3. Portuguese tourism demand trends, occupancy shifts, or regulatory/tax changes affecting visitors.

Exclude generic non-Portugal international airline financial struggles unless it directly involves TAP, SATA/Azores Airlines, or routes into Portugal.
Keep each item in its ORIGINAL language ("PT" or "EN"). Do NOT translate.
Exclude already-covered stories: ${recentHeadlines || 'None'}

Return 4 to 5 items as ONLY valid JSON (no markdown fences):
{
  "items": [
    {
      "id": "unique-slug",
      "lang": "PT",
      "category": "Hotels | Restaurants & Bars | Flights & Routes | Experiences | Trends & Disruptions | Sustainability & Impact",
      "region": "Porto & North | Douro | Lisboa | Alentejo & Comporta | Algarve | Madeira & Azores | Portugal Nationwide",
      "published_date": "7 Dec 2026",
      "title": "Headline in original language",
      "summary": "2 concise sentences in original language explaining what happened and why it matters for a Portugal DMC.",
      "source_name": "Publication Name",
      "source_url": "Direct URL to article"
    }
  ]
}
`
  },
  {
    wave: 'Global Prestige Press (BBC, NYT, Condé Nast, FT, NatGeo, Vogue)',
    prompt: `
Today's date is ${todayStr}.
Search major global consumer, luxury, and prestige travel publications (published within the last 30 days) specifically for articles featuring Portugal, Porto, Douro Valley, Lisbon, Comporta, Alentejo, Algarve, Madeira, or Azores.

Prioritize big-name outlets: BBC Travel, The New York Times (Travel / 36 Hours / Style), Condé Nast Traveler (US) & Condé Nast Traveller (UK), Travel + Leisure, Financial Times (HTSI / Travel), Bloomberg Pursuits, National Geographic Traveller, The Guardian Travel, The Telegraph Travel, Vogue, Wall Street Journal, Robb Report, and Afar.

Look for:
1. Destination spotlights, city guides, "Best Places to Go" rankings, Readers' Choice awards, and luxury hotel/restaurant reviews in Portugal.
2. High-profile cultural, culinary, wine, or slow-travel features shaping international traveler perception of Portugal.

Keep each item in its ORIGINAL language ("EN"). Do NOT translate.
Exclude already-covered stories: ${recentHeadlines || 'None'}

Return 4 to 5 items as ONLY valid JSON (no markdown fences):
{
  "items": [
    {
      "id": "unique-slug",
      "lang": "EN",
      "category": "Hotels | Restaurants & Bars | Flights & Routes | Experiences | Trends & Disruptions | Sustainability & Impact",
      "region": "Porto & North | Douro | Lisboa | Alentejo & Comporta | Algarve | Madeira & Azores | Portugal Nationwide",
      "published_date": "7 Dec 2026",
      "title": "Headline in original language",
      "summary": "2 concise sentences explaining what the publication highlighted and why it matters for a luxury Portugal DMC.",
      "source_name": "Publication Name",
      "source_url": "Direct URL to article"
    }
  ]
}
`
  },
  {
    wave: 'Americas, Australasia & EU Macro Travel Trends on Portugal',
    prompt: `
Today's date is ${todayStr}.
Search recent travel industry, aviation, and consumer trend coverage (published within the last 21 days) from the **Americas** (US, Canada, Brazil—e.g., Skift, Panrotas, Forbes Travel, Globe and Mail), **Australasia** (Australia/New Zealand—e.g., Traveller/SMH, Executive Traveller, Karryon, Australian Financial Review), and **EU travel trend research** (e.g., PhocusWire, European Travel Commission, World Travel Market).

Filter specifically for:
1. How travelers from the Americas (North & South) and Australasia are viewing Portugal right now (new long-haul routes, stopover programs, luxury demand, safety perception, shoulder-season shifts, crowd-avoidance trends).
2. Broader global/EU travel trend research that impacts how a Portuguese DMC designs itineraries for non-EU long-haul clients.
3. Exclude irrelevant international noise (e.g., US domestic airline struggles, non-Portugal hotel openings, generic European budget carrier profit warnings unless they affect Portugal routes).

Keep each item in its ORIGINAL language ("EN" or "PT"). Do NOT translate.
Exclude already-covered stories: ${recentHeadlines || 'None'}

Return 4 items as ONLY valid JSON (no markdown fences):
{
  "items": [
    {
      "id": "unique-slug",
      "lang": "EN",
      "category": "Hotels | Restaurants & Bars | Flights & Routes | Experiences | Trends & Disruptions | Sustainability & Impact",
      "region": "Porto & North | Douro | Lisboa | Alentejo & Comporta | Algarve | Madeira & Azores | Portugal Nationwide",
      "published_date": "7 Dec 2026",
      "title": "Headline in original language",
      "summary": "2 concise sentences explaining the trend or news and how a Portuguese DMC can act on it.",
      "source_name": "Publication Name",
      "source_url": "Direct URL to article"
    }
  ]
}
`
  },
  {
    wave: 'Sustainability, Certifications & Local Impact Projects in Portugal',
    prompt: `
Today's date is ${todayStr}.
Search recent Portuguese and international sustainability, regenerative tourism, and conservation news (published within the last 30 days) across Portugal (Porto, Douro Valley, Northern Portugal, Lisbon, Alentejo/Comporta, Algarve, Madeira, and Azores).

Look across outlets such as Publituris, TNews, Ambitur, Grandes Escolhas, Jornal de Vinhos, Público Azul/Fugas, Expresso, Observador, Green Savers, Ambiente Magazine, Turismo de Portugal, and international sustainable luxury press (Condé Nast Traveller, Positive Luxury, GSTC, Travelife) for:
1. Partner vetting signals: Portuguese hotels, wine estates (quintas), restaurants, or tour suppliers earning B Corp, Travelife, Green Key, Biosphere, Michelin Green Star, Douro + Sustentável, Best of Wine Tourism sustainability awards, or Ser Turismo Sustentável recognition.
2. Local regenerative, biodiversity, river/ocean conservation, heritage restoration, zero-waste gastronomy, or community impact projects in Portugal that a luxury DMC can partner with or integrate into client itineraries.
3. Major Portuguese environmental regulations, national park visitor caps, or sustainable mobility updates affecting travel operations.

Keep each item in its ORIGINAL language ("PT" or "EN"). Do NOT translate.
Exclude already-covered stories: ${recentHeadlines || 'None'}

Return 4 to 5 items as ONLY valid JSON (no markdown fences):
{
  "items": [
    {
      "id": "unique-slug",
      "lang": "PT",
      "category": "Sustainability & Impact",
      "region": "Porto & North | Douro | Lisboa | Alentejo & Comporta | Algarve | Madeira & Azores | Portugal Nationwide",
      "published_date": "7 Dec 2026",
      "title": "Headline in original language",
      "summary": "2 concise sentences explaining the certification, initiative, or project and how it helps a DMC vet suppliers or enrich itineraries.",
      "source_name": "Publication Name",
      "source_url": "Direct URL to article"
    }
  ]
}
`
  }
];

async function runWave(waveObj) {
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: waveObj.prompt,
    config: {
      tools: [{ googleSearch: {} }]
    }
  });

  const rawText = response.text.replace(/```json|```/g, '').trim();
  const parsed = JSON.parse(rawText);
  return parsed.items || [];
}

async function run() {
  const results = await Promise.allSettled(SEARCH_WAVES.map(runWave));
  const now = new Date().toISOString();

  const fetchedItems = results
    .filter(r => r.status === 'fulfilled')
    .flatMap(r => r.value)
    .map(item => ({
      ...item,
      fetched_at: now
    }));

  const seen = new Set(existingItems.map(i => (i.title || i.title_en || '').toLowerCase().trim()));
  const uniqueNew = fetchedItems.filter(item => {
    const key = (item.title || '').toLowerCase().trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const merged = [...uniqueNew, ...existingItems].slice(0, 100);

  fs.mkdirSync('./public', { recursive: true });
  fs.writeFileSync(
    FEED_PATH,
    JSON.stringify({ updated_at: now, items: merged }, null, 2)
  );
  console.log(`Added ${uniqueNew.length} new items (total in feed: ${merged.length}).`);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
