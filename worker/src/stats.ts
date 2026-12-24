// 리포트 서버(report.ohsangplay.com)가 가져가는 앱 기록.
// 모든 앱 공통 모양: GET /api/stats?days= (Authorization: Bearer STATS_KEY)
//   → { counts: [{ day, ev, plat, ver, mode, game, k, n }], devices: [{ day, plat, ver, n }], from, to, retention }
// 원본은 events 테이블(90일)이고, 여기서는 날짜별 횟수로만 줄여서 준다 (기기·계정·방 코드는 나가지 않는다).
// 리포트 서버가 매일 받아 백업하므로 90일이 지나도 날짜별 횟수는 남는다.
import { HttpError, json } from './http';
import type { Env } from './index';

const DAY = 86_400_000;
const KST = 9 * 3_600_000;

export interface StatRow {
  ev: string;
  mode?: string | null;
  game?: string | null;
  k?: string | null;
}

type Data = Record<string, unknown>;

const kstDay = (ms: number) => new Date(ms + KST).toISOString().slice(0, 10);
const kstDayStart = (ms: number) => Math.floor((ms + KST) / DAY) * DAY - KST;
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 구간 나누기: [상한, 이름] 순서대로, 마지막은 그 이상 */
function bucket(v: number | null, edges: [number, string][], over: string): string | null {
  if (v === null) return null;
  for (const [lim, name] of edges) if (v < lim) return name;
  return over;
}
const MIN = 60_000;
const playTime = (ms: number | null) => bucket(ms, [[3 * MIN, 'lt3'], [5 * MIN, '3-5'], [10 * MIN, '5-10'], [20 * MIN, '10-20']], '20+');
const stayTime = (ms: number | null) => bucket(ms, [[10_000, 'lt10s'], [30_000, '10-30s'], [MIN, '30-60s'], [3 * MIN, '1-3m'], [10 * MIN, '3-10m']], '10m+');
const scoreBand = (s: number | null) => bucket(s, [[100, 'lt100'], [150, '100-149'], [200, '150-199'], [250, '200-249']], '250+');
const filledBand = (n: number | null) => bucket(n, [[1, '0'], [4, '1-3'], [8, '4-7'], [12, '8-11']], '12');

const gamesBand = (n: number | null) => bucket(n, [[1, '0'], [2, '1'], [5, '2-4'], [20, '5-19']], '20+');
/** 포글 2배 기록이 테스트인지 (만든 사람·스튜디오). test 값이 없는 것은 전체 공개 전 기록이라 모두 테스트다 */
const isTest = (d: Data) => d.test === undefined || d.test === true;

/** 같이 하기 방식 + 아이템전 여부 ('2v2', '1v1+item' …) */
const matchKind = (d: Data) => (str(d.mode) ? `${d.mode}${d.items ? '+item' : ''}` : null);
const soloKind = (d: Data) => (d.items ? 'item' : 'basic');

/** 이벤트 하나를 리포트 칸(ev·mode·game·k)으로 바꾼다. 공통 이벤트는 open, game_start, game_end. */
export function mapEvent(name: string, d: Data): StatRow[] {
  switch (name) {
    case 'app_open':
      return [{ ev: 'open', mode: d.invite ? 'invite' : 'direct' }];
    case 'screen': {
      const out: StatRow[] = [{ ev: 'screen', mode: str(d.s) }];
      if (str(d.from)) out.push({ ev: 'stay', mode: str(d.from), k: stayTime(num(d.stayMs)) });
      return out;
    }
    case 'app_hide':
      return [{ ev: 'app_hide', mode: str(d.s) }, { ev: 'stay', mode: str(d.s), k: stayTime(num(d.stayMs)) }];
    case 'solo_start':
      return [{ ev: 'game_start', mode: 'solo', game: soloKind(d) }];
    case 'solo_end':
      return [
        { ev: 'game_end', mode: 'solo', game: soloKind(d), k: playTime(num(d.ms)) },
        { ev: 'solo_score', mode: 'solo', game: soloKind(d), k: scoreBand(num(d.score)) },
      ];
    case 'solo_abandon':
      return [{ ev: 'solo_abandon', mode: 'solo', game: soloKind(d), k: filledBand(num(d.filled)) }];
    case 'solo_item':
      return [{ ev: 'item_use', mode: 'solo', k: str(d.item) }];
    case 'solo_buy':
      return [{ ev: 'item_buy', mode: 'solo', k: str(d.item) }];
    case 'solo_offline':
      return [{ ev: 'solo_offline', mode: 'solo', k: str(d.reason) }];
    case 'room_create':
      return [{ ev: 'room_create', mode: 'match', game: matchKind(d) }];
    case 'room_join':
      return [{ ev: d.watch ? 'watch' : 'room_join', mode: 'match', game: matchKind(d), k: d.watch ? str(d.phase) : null }];
    case 'match_start':
      return [{ ev: 'game_start', mode: 'match', game: matchKind(d), k: num(d.players) === null ? null : String(d.players) }];
    case 'match_end':
      return [{ ev: 'game_end', mode: 'match', game: matchKind(d), k: str(d.reason) ?? 'done' }];
    case 'match_leave':
      return [{ ev: 'match_leave', mode: 'match', game: matchKind(d), k: str(d.phase) }];
    case 'match_drop':
      return [{ ev: 'match_drop', mode: 'match', game: matchKind(d), k: filledBand(num(d.filled)) }];
    case 'match_item':
      return [{ ev: 'item_use', mode: 'match', game: matchKind(d), k: str(d.item) }];
    case 'match_buy':
      return [{ ev: 'item_buy', mode: 'match', game: matchKind(d), k: str(d.item) }];
    case 'match_rematch':
      return [{ ev: 'match_rematch', mode: 'match', game: matchKind(d) }];
    case 'cheer':
      return [{ ev: 'cheer', mode: 'match' }];
    case 'jeer':
      return [{ ev: 'jeer', mode: 'match', k: str(d.action) }];
    case 'invite':
      return [{ ev: 'invite', k: str(d.how) }];
    case 'login':
      return [{ ev: 'login', k: str(d.provider), mode: d.isNew ? 'new' : 'again' }];
    case 'login_fail':
      return [{ ev: 'login_fail', k: str(d.provider) }];
    case 'shop_buy':
      return [{ ev: 'shop_buy', k: str(d.item) }];
    case 'ad_reward':
      return [{ ev: 'ad_reward', k: d.watched ? 'watched' : 'skipped', mode: str(d.kind) }];
    case 'pass_offer':
      return [{ ev: 'pass_offer', mode: isTest(d) ? 'test' : str(d.where) }];
    case 'pass_buy':
      return [{ ev: 'pass_buy', k: isTest(d) ? 'test' : d.ok ? 'ok' : 'no' }];
    case 'pass_sale':
      return [{ ev: 'pass_sale', k: gamesBand(num(d.games)) }];
    case 'double_free':
    case 'double_pass':
      return [{ ev: name, mode: isTest(d) ? 'test' : str(d.kind) }];
    case 'attend':
      return [{ ev: 'attend', k: num(d.bonus) ? 'week' : 'day' }];
    case 'nickname':
      return [{ ev: 'nickname', k: d.paid ? 'paid' : 'free' }];
    case 'client_error':
      return [{ ev: 'client_error', k: str(d.kind) }];
    case 'server_error':
      return [{ ev: 'server_error' }];
    case 'ws_reconnect':
      return [{ ev: 'ws_reconnect', k: str(d.screen) }];
    default:
      // rank_submit, app_resume, account_delete 등은 이름 그대로
      return [{ ev: name }];
  }
}

/** 플랫폼: 리포트 화면은 ios·android·web·pogl로 거른다 (모바일 웹도 web, Pogl은 따로). 기기 정보가 없던 옛 앱은 '?' */
const plat = (p: string | null) => (p === 'mweb' ? 'web' : p ?? '?');

function authorized(request: Request, env: Env): boolean {
  const key = env.STATS_KEY;
  if (!key) return false;
  const got = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (got.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= got.charCodeAt(i) ^ key.charCodeAt(i);
  return diff === 0;
}

export async function appStats(request: Request, env: Env, now = Date.now()): Promise<Response> {
  if (!env.STATS_KEY) throw new HttpError(503, '기록 비밀번호가 설정되지 않았어요');
  if (!authorized(request, env)) throw new HttpError(401, '비밀번호가 맞지 않아요');
  const days = Math.min(90, Math.max(1, Number(new URL(request.url).searchParams.get('days')) || 14));
  const start = kstDayStart(now) - (days - 1) * DAY;

  // 날짜별 이벤트 횟수
  const counts = new Map<string, { day: string; ev: string; plat: string; ver: string; mode: string | null; game: string | null; k: string | null; n: number }>();
  const { results } = await env.DB.prepare('SELECT at, name, platform, ver, data FROM events WHERE at >= ? ORDER BY at LIMIT 300000')
    .bind(start)
    .all<{ at: number; name: string; platform: string | null; ver: string | null; data: string | null }>();
  for (const r of results) {
    let d: Data = {};
    try {
      d = r.data ? (JSON.parse(r.data) as Data) : {};
    } catch {
      d = {};
    }
    const day = kstDay(r.at);
    const p = plat(r.platform);
    const ver = r.ver ?? '?';
    for (const row of mapEvent(r.name, d)) {
      const mode = row.mode ?? null, game = row.game ?? null, k = row.k ?? null;
      const id = `${day}|${row.ev}|${p}|${ver}|${mode}|${game}|${k}`;
      const c = counts.get(id);
      if (c) c.n += 1;
      else counts.set(id, { day, ev: row.ev, plat: p, ver, mode, game, k, n: 1 });
    }
  }

  // 날짜별 기기 수 (기기 번호는 세기만 하고 내보내지 않는다)
  const dev = await env.DB.prepare(
    `SELECT date((at + ${KST}) / 1000, 'unixepoch') AS day, COALESCE(platform, '?') AS platform, COALESCE(ver, '?') AS ver, COUNT(DISTINCT device) AS n
       FROM events WHERE at >= ? AND device IS NOT NULL GROUP BY 1, 2, 3`,
  )
    .bind(start)
    .all<{ day: string; platform: string; ver: string; n: number }>();
  const devMap = new Map<string, { day: string; plat: string; ver: string; n: number }>();
  for (const r of dev.results) {
    const p = plat(r.platform === '?' ? null : r.platform);
    const id = `${r.day}|${p}|${r.ver}`;
    const c = devMap.get(id);
    if (c) c.n += r.n; // web과 mweb을 합칠 때 (같은 기기가 둘 다면 조금 더 셀 수 있다)
    else devMap.set(id, { day: r.day, plat: p, ver: r.ver, n: r.n });
  }

  return json({
    counts: [...counts.values(), ...(await passPlay(env, start))],
    devices: [...devMap.values()],
    from: kstDay(start),
    to: kstDay(now),
    retention: await retention(env, start, now),
  });
}

/**
 * 포글 회원이 끝낸 판을 2배 패스 구매자(k: pass)와 아닌 사람(k: none)으로 나눠 센다. 테스트 계정은 뺀다.
 * pass_play = 끝낸 판 (mode: solo·match), pass_user = 그날 한 판이라도 끝낸 사람 수.
 * 구매자의 판은 산 뒤에 끝낸 것만. 판은 점수 포인트 기록으로 세므로 10점이 안 되는 판은 빠진다.
 */
async function passPlay(env: Env, start: number) {
  const { results } = await env.DB.prepare(
    `SELECT date((p.created_at + ${KST}) / 1000, 'unixepoch') AS day,
            CASE WHEN u.pogl_pass_at IS NOT NULL AND p.created_at >= u.pogl_pass_at THEN 'pass' ELSE 'none' END AS k,
            SUM(p.reason = 'solo') AS solo, SUM(p.reason = 'match') AS match, COUNT(DISTINCT p.user_id) AS users
       FROM users u JOIN point_log p ON p.user_id = u.id
      WHERE u.google_sub LIKE 'pogl:%' AND u.pogl_pass_test = 0 AND p.reason IN ('solo', 'match') AND p.created_at >= ?
      GROUP BY 1, 2`,
  )
    .bind(start)
    .all<{ day: string; k: string; solo: number; match: number; users: number }>();
  return results.flatMap((r) => {
    const base = { day: r.day, plat: 'pogl', ver: 'web', game: null, k: r.k };
    return [
      { ...base, ev: 'pass_play', mode: 'solo', n: r.solo },
      { ...base, ev: 'pass_play', mode: 'match', n: r.match },
      { ...base, ev: 'pass_user', mode: null, n: r.users },
    ].filter((c) => c.n > 0);
  });
}

/** 처음 켠 날별로 1·7·30일 뒤에 다시 왔는지 (천 마리 학 카드와 같은 모양) */
async function retention(env: Env, start: number, now: number) {
  const cohorts = await env.DB.prepare(
    `SELECT device, date((first_at + ${KST}) / 1000, 'unixepoch') AS day FROM devices WHERE first_at >= ? LIMIT 100000`,
  )
    .bind(start)
    .all<{ device: string; day: string }>();
  if (!cohorts.results.length) return [];
  const seen = await env.DB.prepare(
    `SELECT DISTINCT device, date((at + ${KST}) / 1000, 'unixepoch') AS day FROM events WHERE at >= ? AND device IS NOT NULL LIMIT 300000`,
  )
    .bind(start)
    .all<{ device: string; day: string }>();
  const days = new Map<string, Set<string>>();
  for (const r of seen.results) {
    let s = days.get(r.device);
    if (!s) days.set(r.device, (s = new Set()));
    s.add(r.day);
  }
  const today = kstDay(now);
  const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const by = new Map<string, { day: string; n: number; d1: number; d7: number; d30: number }>();
  for (const { device, day } of cohorts.results) {
    let c = by.get(day);
    if (!c) by.set(day, (c = { day, n: 0, d1: 0, d7: 0, d30: 0 }));
    c.n += 1;
    const s = days.get(device);
    if (!s) continue;
    if (plus(day, 1) <= today && s.has(plus(day, 1))) c.d1 += 1;
    if (plus(day, 7) <= today && s.has(plus(day, 7))) c.d7 += 1;
    if (plus(day, 30) <= today && s.has(plus(day, 30))) c.d30 += 1;
  }
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day));
}
