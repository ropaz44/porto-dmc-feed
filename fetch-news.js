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

const recentHeadlines = existingItems
  .slice(0, 30)
  .map(i => i.title || i.title_en)
  .join(' | ');

const prompt = `
You are a luxury Destination Management Company (DMC) intelligence analyst based in Porto, Portugal.
Search today's and this week's Portuguese and international hospitality, aviation, gastronomy, and luxury lifestyle news outlets (e.g., Publituris, Boa Cama Boa Mesa, Time Out Porto/Lisboa, NiT, Condé Nast Traveler, Travel + Leisure, TNews, airline route announcements).

Find 6 to 8 high-buzz, genuinely noteworthy developments across Portugal (prioritizing Porto, Douro Valley, Lisbon, Comporta, Alentejo, Algarve, Madeira, and Azores) in these categories:
- "Hotels" (new luxury/boutique hotel openings, major renovations, Michelin Keys)
- "Restaurants & Bars" (hyped restaurant openings, rooftop bars, Michelin stars, celebrity chef projects)
- "Flights" (new direct flight routes to OPO/LIS/FAO/FNC, business class upgrades, private aviation)
- "Experiences" (exclusive wine estates, private yacht/river charters, cultural exhibitions, luxury rail/tours)

Keep each item in the ORIGINAL language of the source article (Portuguese for Portuguese outlets, English for English outlets). Do NOT translate into a second language.

Exclude these already-covered stories: ${recentHeadlines || 'None yet'}

Return ONLY valid JSON (no markdown fences) matching this exact schema:
{
  "items": [
    {
      "id": "unique-slug-date",
      "lang": "PT | EN",
      "category": "Hotels | Restaurants & Bars | Flights | Experiences",
      "region": "Porto | Douro | Lisboa | Alentejo | Algarve | Ilhas | Portugal",
      "title": "Crisp headline in the article's original language",
      "summary": "2 concise sentences in the article's original language explaining what it is and why it matters for luxury VIP travelers.",
      "source_name": "Publication Name",
      "source_url": "Direct URL to the article"
    }
  ]
}
`;

async function run() {
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }]
    }
  });

  const rawText = response.text.replace(/```json|```/g, '').trim();
  const parsed = JSON.parse(rawText);
  const now = new Date().toISOString();

  const newItems = (parsed.items || []).map(item => ({
    ...item,
    published_at: now
  }));

  const merged = [...newItems, ...existingItems].slice(0, 40);

  fs.mkdirSync('./public', { recursive: true });
  fs.writeFileSync(
    FEED_PATH,
    JSON.stringify({ updated_at: now, items: merged }, null, 2)
  );
  console.log(`Updated feed with ${newItems.length} new items.`);
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
