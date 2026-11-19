import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const API = 'https://open.faceit.com/data/v4';
const cache = new Map();

// Read .env without adding a dependency. Existing environment variables take priority.
try {
  const envText = await readFile(join(ROOT, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

async function faceit(path, params = {}) {
  const url = new URL(`${API}${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.FACEIT_API_KEY}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const error = new Error(`FACEIT API ответил ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function teamEntries(teams) { return Object.entries(teams || {}); }
function getWinner(match) { return match?.results?.winner || ''; }

function aggregateMatches(items, playerId, nickname) {
  const opponents = new Map();
  let wins = 0, losses = 0, skipped = 0;
  const lossMatches = [];
  for (const match of items) {
    const winner = getWinner(match);
    const teams = teamEntries(match.teams);
    const own = teams.find(([, team]) => (team.players || []).some(player => player.player_id === playerId || player.nickname?.toLowerCase() === nickname.toLowerCase()));
    if (!winner || !own) { skipped++; continue; }
    const [ownKey, ownTeam] = own;
    const idsFor = ([key, team]) => [team.team_id, key, team.type].filter(Boolean).map(String);
    const winningTeam = teams.find(entry => idsFor(entry).includes(String(winner)));
    if (!winningTeam) { skipped++; continue; }
    if (winningTeam[0] === ownKey) { wins++; continue; }
    losses++;
    const enemies = teams.filter(([key, team]) => key !== ownKey && team.team_id !== ownTeam.team_id)
      .flatMap(([, team]) => team.players || []);
    const date = Number(match.finished_at || match.started_at || 0);
    const matchInfo = { id: match.match_id, date, href: match.faceit_url, competition: match.competition_name || 'FACEIT', winner };
    lossMatches.push(matchInfo);
    for (const enemy of enemies) {
      const id = enemy.player_id || enemy.nickname;
      if (!id || id === playerId) continue;
      const row = opponents.get(id) || {
        id, nickname: enemy.nickname || enemy.game_player_name || 'Игрок FACEIT', avatar: enemy.avatar || '',
        faceitUrl: enemy.faceit_url || `https://www.faceit.com/en/players/${encodeURIComponent(enemy.nickname || '')}`,
        losses: 0, lastLostAt: 0, level: Number(enemy.skill_level || 0)
      };
      row.losses++;
      row.lastLostAt = Math.max(row.lastLostAt, date);
      if (enemy.avatar) row.avatar = enemy.avatar;
      if (enemy.faceit_url) row.faceitUrl = enemy.faceit_url;
      if (enemy.skill_level) row.level = Number(enemy.skill_level);
      opponents.set(id, row);
    }
  }
  return {
    wins, losses, skipped,
    lossMatches: lossMatches.sort((a,b) => b.date-a.date).slice(0, 8),
    opponents: [...opponents.values()].sort((a,b) => b.losses-a.losses || b.lastLostAt-a.lastLostAt)
  };
}

async function analyze(nickname, days) {
  if (!process.env.FACEIT_API_KEY || process.env.FACEIT_API_KEY.includes('paste_your_')) {
    const error = new Error('Добавьте FACEIT_API_KEY в файл .env, чтобы включить загрузку данных.');
    error.code = 'FACEIT_API_KEY_MISSING'; throw error;
  }
  const cacheKey = `${nickname.toLowerCase()}:${days}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.data;
  const profile = await faceit('/players', { nickname, game: 'cs2' });
  const playerId = profile.player_id;
  const now = Math.floor(Date.now()/1000);
  const from = days === 'all' ? undefined : now - Number(days) * 86400;
  const items = [];
  // FACEIT supports history offsets up to 1000. Pull in pages of 100 to reduce API calls.
  for (let offset=0; offset<=900; offset+=100) {
    const params = { game: 'cs2', offset, limit: 100 };
    params.from = from ?? 0; // FACEIT defaults to one month when `from` is omitted.
    const page = await faceit(`/players/${encodeURIComponent(playerId)}/history`, params);
    const batch = page.items || [];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  const summary = aggregateMatches(items, playerId, profile.nickname || nickname);
  const result = {
    profile: {
      id: playerId, nickname: profile.nickname || nickname, avatar: profile.avatar || '', country: profile.country || '',
      elo: profile.games?.cs2?.faceit_elo ?? null, level: profile.games?.cs2?.skill_level ?? null,
      url: profile.faceit_url || `https://www.faceit.com/en/players/${encodeURIComponent(profile.nickname || nickname)}`
    },
    days, fetched: items.length, analyzed: summary.wins + summary.losses, wins: summary.wins,
    losses: summary.losses, skipped: summary.skipped, opponents: summary.opponents, recentLosses: summary.lossMatches,
    capped: items.length >= 1000, updatedAt: new Date().toISOString()
  };
  cache.set(cacheKey, { at: Date.now(), data: result });
  return result;
}

const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.json':'application/json; charset=utf-8' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/analyze') {
    const nickname = (url.searchParams.get('nickname') || 'zuXXXra').trim();
    const days = url.searchParams.get('days') || '90';
    if (!/^[\p{L}\p{N}_\-.]{2,32}$/u.test(nickname)) {
      res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Ник должен содержать 2–32 буквы, цифры, точки, дефисы или подчёркивания.'})); return;
    }
    if (!['30','90','365','all'].includes(days)) {
      res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Выберите один из доступных периодов.'})); return;
    }
    try {
      const data = await analyze(nickname, days);
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(data));
    } catch (error) {
      const status = error.code === 'FACEIT_API_KEY_MISSING' ? 503 : (error.status === 401 || error.status === 403 ? 502 : error.status || 500);
      const message = error.code === 'FACEIT_API_KEY_MISSING' ? error.message :
        error.status === 401 || error.status === 403 ? 'FACEIT отклонил API-ключ. Проверьте ключ в .env и его тип (Server side).' :
        error.status === 404 ? 'Профиль или история матчей не найдены для этого ника и игры.' :
        error.status === 429 ? 'FACEIT временно ограничил частоту запросов. Подождите немного и попробуйте снова.' :
        error.name === 'TimeoutError' ? 'FACEIT не ответил вовремя. Попробуйте ещё раз.' : 'Не удалось получить данные FACEIT. Проверьте соединение и попробуйте позже.';
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify({error:message, code:error.code || ''}));
    }
    return;
  }
  const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = normalize(join(PUBLIC, requested));
  const rel = relative(PUBLIC, file);
  if (rel.startsWith('..') || isAbsolute(rel)) { res.writeHead(403); res.end('Forbidden'); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, {'Content-Type':types[extname(file)] || 'application/octet-stream'}); res.end(body);
  } catch {
    res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); res.end('Not found');
  }
});
server.listen(PORT, () => console.log(`FACEIT «Долгий список» готов: http://localhost:${PORT}`));
