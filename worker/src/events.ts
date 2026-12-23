// 사용 기록(분석용). 게임 이벤트는 서버가, 화면 이동·오류는 화면(클라이언트)이 보낸다.
// 저장하지 않는 것: 이메일·이름·IP·User-Agent 원본·광고 ID. 국가는 Cloudflare 국가 코드만 남긴다.
import type { Env } from './index';
import { HttpError, json } from './http';

/** 원본 이벤트 보관 기간. 이보다 오래된 건 일별 집계만 남기고 지운다. */
export const EVENT_RETENTION_MS = 90 * 86_400_000;

const PLATFORMS = new Set(['web', 'mweb', 'ios', 'android', 'pogl']);
const NAME_RE = /^[a-z][a-z0-9_]{1,31}$/;
const MAX_DATA = 1500;

export interface ClientInfo {
  device: string | null;
  platform: string | null;
  ver: string | null;
  country: string | null;
}

export interface Ev {
  name: string;
  data?: Record<string, unknown> | null;
  userId?: string | null;
  client?: ClientInfo | null;
  at?: number;
  src?: 'server' | 'client';
}

/** "기기ID|플랫폼|버전" (X-Client 헤더나 WebSocket 주소의 c=) → 확인된 값만 */
export function parseClientTag(tag: string | null | undefined, country: string | null = null): ClientInfo {
  const [d, p, v] = (tag ?? '').slice(0, 100).split('|');
  return {
    device: d && /^[A-Za-z0-9-]{8,40}$/.test(d) ? d : null,
    platform: p && PLATFORMS.has(p) ? p : null,
    ver: v && /^[0-9A-Za-z.-]{1,16}$/.test(v) ? v : null,
    country: country && /^[A-Z]{2}$/.test(country) ? country : null,
  };
}

export function countryOf(request: Request): string | null {
  return (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
}

export function clientOf(request: Request): ClientInfo {
  return parseClientTag(request.headers.get('X-Client'), countryOf(request));
}

function dataJson(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;
  const s = JSON.stringify(data);
  return s.length > MAX_DATA ? JSON.stringify({ truncated: true, head: s.slice(0, MAX_DATA - 40) }) : s;
}

/** 이벤트 여러 개를 한 번에 저장한다. 실패해도 게임 진행에는 영향을 주지 않는다. */
export async function writeEvents(env: Env, evs: Ev[]): Promise<void> {
  if (!evs.length) return;
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  const seen = new Map<string, { c: ClientInfo; userId: string | null; at: number }>();
  for (const ev of evs) {
    const c = ev.client ?? null;
    const at = ev.at ?? now;
    stmts.push(
      env.DB.prepare(
        'INSERT INTO events (at, name, src, device, user_id, platform, ver, country, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(at, ev.name, ev.src ?? 'server', c?.device ?? null, ev.userId ?? null, c?.platform ?? null, c?.ver ?? null, c?.country ?? null, dataJson(ev.data)),
    );
    if (c?.device) {
      const prev = seen.get(c.device);
      seen.set(c.device, { c, userId: ev.userId ?? prev?.userId ?? null, at: Math.max(at, prev?.at ?? 0) });
    }
  }
  // 기기별 처음·마지막 접속 (재방문율용)
  for (const [device, { c, userId, at }] of seen) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO devices (device, first_at, last_at, platform, ver, country, user_id) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(device) DO UPDATE SET
           last_at = MAX(last_at, excluded.last_at),
           platform = COALESCE(excluded.platform, platform),
           ver = COALESCE(excluded.ver, ver),
           country = COALESCE(excluded.country, country),
           user_id = COALESCE(excluded.user_id, user_id)`,
      ).bind(device, at, c.platform, c.ver, c.country, userId),
    );
  }
  try {
    await env.DB.batch(stmts);
  } catch (err) {
    console.error('이벤트 저장 실패', err);
  }
}

/* ------------------------------------------------ 요청 하나 동안 모았다가 응답 뒤에 저장 */

const pending = new WeakMap<Request, Ev[]>();

/** 서버 이벤트를 남긴다. 실제 저장은 응답을 보낸 뒤(waitUntil)에 한 번에 한다. */
export function track(request: Request, name: string, data?: Record<string, unknown> | null, userId?: string | null): void {
  let list = pending.get(request);
  if (!list) pending.set(request, (list = []));
  list.push({ name, data, userId, at: Date.now() });
}

/** 이 요청에서 모인 이벤트 (기기 정보를 붙여서) */
export function takeEvents(request: Request): Ev[] {
  const list = pending.get(request);
  if (!list?.length) return [];
  pending.delete(request);
  const client = clientOf(request);
  return list.map((ev) => ({ ...ev, client }));
}

/* ------------------------------------------------ 화면(클라이언트)이 보내는 기록 */

const MAX_BODY = 32_000;
const MAX_EVENTS = 50;

/**
 * POST /api/log  body(text/plain JSON): { c: "기기|플랫폼|버전", e: [{ n: 이름, t: 시각(ms), x: {상세} }] }
 * 화면을 닫을 때 sendBeacon으로도 오므로 text/plain을 받는다 (CORS 사전 요청이 생기지 않게).
 */
export async function receiveLog(request: Request, env: Env, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, '너무 커요');
  let body: { c?: unknown; e?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, '잘못된 요청이에요');
  }
  const client = parseClientTag(typeof body.c === 'string' ? body.c : null, countryOf(request));
  if (!client.device || !Array.isArray(body.e)) throw new HttpError(400, '잘못된 요청이에요');
  const now = Date.now();
  const evs: Ev[] = [];
  for (const raw of body.e.slice(0, MAX_EVENTS)) {
    if (!raw || typeof raw !== 'object') continue;
    const { n, t, x } = raw as { n?: unknown; t?: unknown; x?: unknown };
    if (typeof n !== 'string' || !NAME_RE.test(n)) continue;
    // 기기 시계가 틀릴 수 있어서 하루 전 ~ 지금 사이만 믿는다.
    const at = typeof t === 'number' && t > now - 86_400_000 && t <= now + 60_000 ? Math.min(t, now) : now;
    const data = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
    evs.push({ name: n, data, client, at, src: 'client' });
  }
  waitUntil(writeEvents(env, evs));
  return json({ ok: true, n: evs.length });
}

/* ------------------------------------------------ 하루 집계 (매일 새벽 정리 때) */

const KST = 9 * 3_600_000;
const DAY = 86_400_000;

/** 한국 시간 기준 그날 0시 (ms) */
export function kstDay(ms: number): number {
  return Math.floor((ms + KST) / DAY) * DAY - KST;
}

export function dayLabel(start: number): string {
  return new Date(start + KST).toISOString().slice(0, 10);
}

/** [start, start+하루) 집계를 daily_stats에 넣는다. 다시 돌려도 같은 값으로 덮어쓴다. */
export function aggregateStatements(env: Env, start: number): D1PreparedStatement[] {
  const end = start + DAY;
  const day = dayLabel(start);
  const up = `INSERT INTO daily_stats (day, metric, dim, value)`;
  const tail = `ON CONFLICT(day, metric, dim) DO UPDATE SET value = excluded.value`;
  const s = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args);
  return [
    // 하루 이용 기기 수 (전체 / 플랫폼별)
    s(`${up} SELECT ?1, 'dau', 'all', COUNT(DISTINCT device) FROM events WHERE at >= ?2 AND at < ?3 AND device IS NOT NULL ${tail}`, day, start, end),
    s(`${up} SELECT ?1, 'dau', COALESCE(platform, '?'), COUNT(DISTINCT device) FROM events
         WHERE at >= ?2 AND at < ?3 AND device IS NOT NULL GROUP BY COALESCE(platform, '?') ${tail}`, day, start, end),
    // 로그인한 사람 수
    s(`${up} SELECT ?1, 'dau_login', 'all', COUNT(DISTINCT user_id) FROM events WHERE at >= ?2 AND at < ?3 AND user_id IS NOT NULL ${tail}`, day, start, end),
    // 처음 온 기기
    s(`${up} SELECT ?1, 'new', 'all', COUNT(*) FROM devices WHERE first_at >= ?2 AND first_at < ?3 ${tail}`, day, start, end),
    s(`${up} SELECT ?1, 'new', COALESCE(platform, '?'), COUNT(*) FROM devices
         WHERE first_at >= ?2 AND first_at < ?3 GROUP BY COALESCE(platform, '?') ${tail}`, day, start, end),
    // 이벤트 이름별 횟수
    s(`${up} SELECT ?1, 'event', name, COUNT(*) FROM events WHERE at >= ?2 AND at < ?3 GROUP BY name ${tail}`, day, start, end),
    // 재방문: 하루 전·7일 전에 처음 온 기기 중 오늘 다시 온 수 (처음 온 날짜에 기록)
    ...[1, 7].map((n) =>
      s(
        `${up} SELECT ?1, ?2, 'all', COUNT(*) FROM devices d
            WHERE d.first_at >= ?3 AND d.first_at < ?4
              AND EXISTS (SELECT 1 FROM events e WHERE e.device = d.device AND e.at >= ?5 AND e.at < ?6) ${tail}`,
        dayLabel(start - n * DAY),
        `ret_d${n}`,
        start - n * DAY,
        end - n * DAY,
        start,
        end,
      ),
    ),
  ];
}
