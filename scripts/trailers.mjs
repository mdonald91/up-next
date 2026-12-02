// Collects new trailers from official studio YouTube channels into trailers.json.
// Runs on GitHub Actions (see .github/workflows/trailers.yml). Only the channels
// listed here are read, and each must report the expected channel name, so no
// fan-made or AI uploads can get in.
import { readFile, writeFile } from 'node:fs/promises';

const CHANNELS = [
  ['UCjmJDM5pRKbUlVIzDYYWb6g', 'Warner Bros'],
  ['UCq0OueAsdxH6b8nyAspwViw', 'Universal Pictures'],
  ['UCz97F7dMxBNOfGYu3rx8aCw', 'Sony Pictures'],
  ['UCvC4D8onUfXzvjTOM-dBfEA', 'Marvel'],
  ['UCF9imwPMSGz4Vq1NiTWCC7g', 'Paramount'],
  ['UC_976xMxPgzIa290Hqtk-9g', 'Disney'],
  ['UC2-BeLxzUBSs0uSrmzWhJuQ', '20th Century'],
  ['UCJ6nMHaJPZvsJ-HmUmj1SeA', 'Lionsgate'],
  ['UCuPivVjnfNo4mb3Oog_frZg', 'A24'],
  ['UCWOA1ZGywLbqmigxE4Qlvuw', 'Netflix'],
  ['UCor9rW6PgxSQ9vUPWQdnaYQ', 'Searchlight'],
  ['UCQJWtTnAHhEG5w4uN0udnUQ', 'Prime Video'],
  ['UC1Myj674wRVXB9I4c6Hm5zA', 'Apple TV'],
  ['UCi8e0iOVk1fEOogdfu4YgfA', 'Rotten Tomatoes Trailers'], // Fandango-owned; re-posts official trailers
];

const KEEP_DAYS = 120;
const MAX = 300;
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const tag = (xml, t) => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1].trim()) : ''; };
const isTrailer = (title) => /\b(trailer|teaser)\b/i.test(title) && !/\b(reaction|breakdown|explained|recap|review)\b/i.test(title);

let old = [];
try { old = JSON.parse(await readFile('trailers.json', 'utf8')).items || []; } catch { /* first run */ }
const byId = new Map(old.map((x) => [x.id, x]));
const report = [];

for (const [cid, expect] of CHANNELS) {
  try {
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${cid}`);
    if (!res.ok) { report.push(`${expect}: HTTP ${res.status}`); continue; }
    const xml = await res.text();
    const head = xml.split('<entry>')[0];
    const name = tag(head, 'title');
    if (!name.toLowerCase().includes(expect.toLowerCase())) { report.push(`${expect}: SKIPPED, channel is "${name}"`); continue; }
    let n = 0;
    for (const e of xml.split('<entry>').slice(1)) {
      const id = tag(e, 'yt:videoId');
      const title = tag(e, 'title');
      const link = (e.match(/<link rel="alternate" href="([^"]+)"/) || [])[1] || '';
      if (!id || link.includes('/shorts/') || !isTrailer(title)) continue;
      byId.set(id, { id, title, channel: name, published: tag(e, 'published') });
      n++;
    }
    report.push(`${expect}: ok (${name}), ${n} trailers`);
  } catch (err) {
    report.push(`${expect}: error ${err.message}`);
  }
}

const cutoff = Date.now() - KEEP_DAYS * 864e5;
const items = [...byId.values()]
  .filter((x) => Date.parse(x.published) > cutoff)
  .sort((a, b) => b.published.localeCompare(a.published))
  .slice(0, MAX);
const out = JSON.stringify({ updated: new Date().toISOString(), items }, null, 1);
await writeFile('trailers.json', out + '\n');
console.log(report.join('\n'));
console.log(`${items.length} trailers saved`);
