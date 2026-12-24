import { YachtRoom } from './room';
import { isMode, isRoomCode, randomRoomCode } from './match';
import {
  GAME_RETENTION_MS,
  RANK_WINDOW_MS,
  SoloError,
  type SoloState,
  isFinished,
  newSolo,
  parseState,
  soloBuy,
  soloItem,
  soloRoll,
  soloScore,
  soloTotal,
  validateInitials,
  weekEnd,
  weekStart,
} from './solo';
import { HttpError, json, readJson } from './http';
import { accountRoute, grantPoints, optionalUser, requireUser, spendPoints } from './account';
import { parseAvatar } from '../../web/js/avatar.js';
import { ITEM_BUY_COST, scorePoints } from '../../web/js/points.js';
import { withoutPrefix } from './routing';
import { appStats } from './stats';
import { POGL_AUTH_ORIGINS, isAllowedOrigin, rankingSource } from './origins';
import { EVENT_RETENTION_MS, aggregateStatements, clientOf, countryOf, kstDay, receiveLog, takeEvents, track, writeEvents } from './events';

export { YachtRoom };

export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace<YachtRoom>;
  ALLOWED_ORIGINS?: string;
  /** 구글 로그인 OAuth 클라이언트 ID. 없으면 로그인을 쓸 수 없다. */
  GOOGLE_CLIENT_ID?: string;
  /** 앱(iOS 등)용 구글 클라이언트 ID (쉼표로 구분). 앱의 네이티브 구글 로그인 토큰도 받는다. */
  GOOGLE_APP_CLIENT_IDS?: string;
  /** 로컬 개발용 로그인(.dev.vars). 배포에서는 쓰지 않는다. */
  DEV_LOGIN?: string;
  /** Apple로 로그인: 허용하는 앱 번들 ID (쉼표로 구분) */
  APPLE_CLIENT_IDS?: string;
  /** Apple 연결 해제용 비밀값 (배포 때 GitHub Secrets에서 넣는다). 없으면 로그인만 되고 해제는 건너뛴다. */
  APPLE_TEAM_ID?: string;
  APPLE_SIGNIN_KEY_ID?: string;
  APPLE_SIGNIN_P8?: string;
  /** 리포트 서버가 기록을 가져갈 때 쓰는 비밀번호 (리포트 저장소의 KEY_YAHCHOO와 같은 값) */
  STATS_KEY?: string;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !isAllowedOrigin(origin, env.ALLOWED_ORIGINS)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client',
    'Access-Control-Max-Age': '86400',
    'Timing-Allow-Origin': origin,
    Vary: 'Origin',
  };
}

/** 새 방을 만들고 방 코드를 돌려준다. body: { mode: '1v1' | '1v1v1' | '2v2' } */
/**
 * 방(Durable Object)은 처음 만든 사람이 연결된 데이터센터 근처에 생긴다.
 * 한국 사용자가 회선에 따라 미국(시애틀 등)으로 연결되면 방이 미국에 생겨 같이 하기가 1초 넘게 느려지므로,
 * 사용자·DB가 있는 아시아에 만들도록 지정한다. (이미 만들어진 방은 원래 자리에 그대로 있다)
 */
function roomStub(env: Env, code: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(code), { locationHint: 'apac' });
}

async function createRoom(request: Request, env: Env): Promise<Response> {
  let mode: unknown;
  let items = false;
  try {
    const body = (await request.json()) as { mode?: unknown; items?: unknown };
    mode = body.mode;
    items = body.items === true;
  } catch {
    // 아래에서 처리
  }
  if (!isMode(mode)) throw new HttpError(400, '게임 방식을 골라 주세요');

  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomRoomCode();
    const stub = roomStub(env, code);
    const res = await stub.fetch(`https://room/init?code=${code}&mode=${mode}&items=${items ? 1 : 0}`, { method: 'POST' });
    if (res.status === 201) {
      track(request, 'room_create', { code, mode, items }, (await optionalUser(request, env))?.id);
      return json({ code, mode, items }, 201);
    }
  }
  throw new HttpError(503, '방을 만들지 못했어요. 잠시 후 다시 시도해 주세요');
}

/** 방 WebSocket 연결을 해당 방(Durable Object)으로 넘긴다. */
function connectRoom(request: Request, env: Env, code: string, url: URL): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (origin && !isAllowedOrigin(origin, env.ALLOWED_ORIGINS)) throw new HttpError(403, '허용되지 않은 주소예요');
  if (!isRoomCode(code)) throw new HttpError(400, '방 코드가 올바르지 않아요');
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, 'WebSocket 연결이 필요해요');
  const stub = roomStub(env, code);
  // 방에서 남기는 기록에 국가를 붙일 수 있게 넘긴다 (방 안에서는 알 수 없음).
  const search = new URLSearchParams(url.search);
  search.delete('cc');
  const cc = countryOf(request);
  if (cc) search.set('cc', cc);
  return stub.fetch(`https://room/ws?${search}`, request);
}

/** 속도 점검용: 방이 어느 데이터센터에서 돌고 있는지 */
async function roomWhere(env: Env, code: string): Promise<Response> {
  if (!isRoomCode(code)) throw new HttpError(400, '방 코드가 올바르지 않아요');
  // 방이 준 응답은 헤더를 바꿀 수 없어서 새로 만든다 (CORS 헤더를 붙여야 함)
  const res = await roomStub(env, code).fetch('https://room/where');
  return json(await res.json());
}

/* ---------------------------------------------------------------- 혼자 하기 (랭킹용) */

const MAX_RANKING_LIMIT = 100;

function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

function requireGameId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw new HttpError(400, '게임 정보가 올바르지 않아요');
  return value;
}

interface GameRow {
  id: string;
  state: string;
  version: number;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
  total: number | null;
  ranked: number;
  user_id: string | null;
}

function withinWindow(row: Pick<GameRow, 'finished_at'>, now: number): boolean {
  return row.finished_at !== null && now - row.finished_at <= RANK_WINDOW_MS;
}

function soloView(
  id: string,
  state: SoloState,
  row: Pick<GameRow, 'finished_at' | 'ranked' | 'user_id'>,
  now: number,
  stored?: { state: string; version: number },
) {
  const finished = isFinished(state);
  return {
    gameId: id,
    /**
     * 저장된 상태 그대로와 버전. 다음 요청에 함께 보내면 서버가 다시 읽지 않고 한 번에 저장한다.
     * (저장된 값과 똑같을 때만 저장되므로 고치거나 예전 값을 보내면 그냥 느린 길로 처리된다)
     */
    sync: stored ?? null,
    sheet: state.sheet,
    dice: state.dice,
    held: state.held,
    rollsLeft: state.rollsLeft,
    rollSeq: state.rollSeq,
    /** 아이템전: 남은 아이템과 산 아이템. 기본전이면 null. */
    items: state.items ?? null,
    bought: state.items ? (state.bought ?? { reroll: 0, erase: 0, flip: 0 }) : null,
    bonusRoll: !!state.bonusRoll,
    finished,
    total: soloTotal(state),
    /** 로그인한 계정의 판: 끝나면 포인트와 랭킹이 자동으로 들어간다. */
    linked: !!row.user_id,
    // 로그인하지 않은 판은 끝낸 뒤 24시간 안에 이니셜로 등록할 수 있다.
    rankable: finished && !row.user_id && !row.ranked && withinWindow(row, now),
    // 로그인하지 않고 끝낸 판은 24시간 안에 로그인하면 포인트를 받을 수 있다.
    claimable: finished && !row.user_id && withinWindow(row, now),
  };
}

async function loadGame(env: Env, id: string): Promise<GameRow> {
  const row = await env.DB.prepare('SELECT * FROM solo_games WHERE id = ?').bind(id).first<GameRow>();
  if (!row) throw new HttpError(404, '게임을 찾을 수 없어요');
  return row;
}

async function startSolo(request: Request, env: Env): Promise<Response> {
  const user = await optionalUser(request, env);
  let items = false;
  try {
    items = ((await request.json()) as { items?: unknown })?.items === true;
  } catch {
    // 빈 요청이면 기본전
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  const state = newSolo(items);
  const raw = JSON.stringify(state);
  await env.DB.prepare('INSERT INTO solo_games (id, state, started_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?)')
    .bind(id, raw, now, now, user?.id ?? null)
    .run();
  track(request, 'solo_start', { game: id, items }, user?.id);
  return json(soloView(id, state, { finished_at: null, ranked: 0, user_id: user?.id ?? null }, now, { state: raw, version: 0 }), 201);
}

async function getSolo(env: Env, id: string): Promise<Response> {
  const row = await loadGame(env, requireGameId(id));
  return json(soloView(row.id, parseState(row.state), row, Date.now(), { state: row.state, version: row.version }));
}

/* 랭킹은 로그인한 사람마다 가장 좋은 기록 하나만, 로그인하지 않은 기록은 판마다 보여 준다. */
const RANK_GROUPS = `SELECT COALESCE(user_id, 'g' || id) AS who, MAX(score) AS best FROM rankings WHERE played_at >= ?1 GROUP BY who`;

/** [score]보다 높은 기록을 가진 사람(또는 판) 수 + 1 */
async function rankOf(env: Env, score: number, since: number): Promise<number> {
  const row = await env.DB.prepare(`WITH r AS (${RANK_GROUPS}) SELECT COUNT(*) AS n FROM r WHERE best > ?2`)
    .bind(since, score)
    .first<{ n: number }>();
  return (row?.n ?? 0) + 1;
}

/** 로그인한 사용자의 최고 기록과 순위 */
async function userRank(env: Env, userId: string, since: number): Promise<{ best: number; rank: number } | null> {
  const best = await env.DB.prepare('SELECT MAX(score) AS best FROM rankings WHERE user_id = ? AND played_at >= ?')
    .bind(userId, since)
    .first<{ best: number | null }>();
  if (best?.best === null || best?.best === undefined) return null;
  return { best: best.best, rank: await rankOf(env, best.best, since) };
}

/** 랭킹에 남기는 출처 (화면·API 응답에는 내보내지 않는다) */
function sourceOf(request: Request) {
  return rankingSource(request.headers.get('Origin'), clientOf(request).platform);
}

/**
 * 로그인한 계정의 판이 끝났을 때: 점수만큼 포인트를 주고 랭킹에 올린다. (몇 번 불려도 한 번만)
 */
async function settleUserGame(
  request: Request,
  env: Env,
  row: Pick<GameRow, 'id'>,
  userId: string,
  total: number,
  finishedAt: number,
  items: boolean,
) {
  const points = scorePoints(total);
  const earned = await grantPoints(env, userId, points, 'solo', row.id);
  await env.DB.batch([
    env.DB.prepare('UPDATE solo_games SET ranked = 1 WHERE id = ? AND ranked = 0').bind(row.id),
    env.DB.prepare(
      `INSERT INTO rankings (game_id, initials, score, played_at, created_at, user_id, items, source)
       VALUES (?, '', ?, ?, ?, ?, ?, ?) ON CONFLICT(game_id) DO NOTHING`,
    ).bind(row.id, total, finishedAt, Date.now(), userId, items ? 1 : 0, sourceOf(request)),
  ]);
  const now = Date.now();
  const me = await env.DB.prepare('SELECT points FROM users WHERE id = ?').bind(userId).first<{ points: number }>();
  return {
    points: earned ? points : 0,
    balance: me?.points ?? 0,
    week: await userRank(env, userId, weekStart(now)),
    all: await userRank(env, userId, 0),
  };
}

/**
 * 굴리기·적기 공통: 바꾸고, 그 사이 다른 요청이 끼어들지 않았을 때만 저장한다.
 *
 * 빠른 길: 화면이 지난 응답의 상태(sync)를 함께 보내면 다시 읽지 않고 바로 저장한다.
 *   저장할 때 "id·버전·상태 문자열이 모두 같은 행"만 바꾸므로, 상태를 고치거나 예전 상태를 보내면
 *   아무 행도 바뀌지 않고 느린 길로 넘어간다. → 데이터베이스 왕복 1번
 * 느린 길: 읽고, 바꾸고, 저장. → 왕복 2번
 */
async function updateSolo(
  request: Request,
  env: Env,
  change: (state: SoloState, body: Record<string, unknown>) => SoloState,
  /** 성공하면 남길 이벤트 이름 (굴리기·적기는 너무 많아서 남기지 않는다) */
  eventName?: string,
): Promise<Response> {
  const body = await readJson(request);
  const ok = (res: Response) => {
    if (eventName) track(request, eventName, { game: gameId, item: typeof body.item === 'string' ? body.item : null });
    return res;
  };
  const gameId = requireGameId(body.gameId);
  const sync = body.sync as { state?: unknown; version?: unknown } | undefined;
  if (sync && typeof sync.state === 'string' && sync.state.length < 4000 && Number.isInteger(sync.version)) {
    let claimed: SoloState | null = null;
    try {
      claimed = parseState(sync.state);
    } catch {
      claimed = null;
    }
    if (claimed) {
      const fast = await applySolo(env, gameId, claimed, sync.state, sync.version as number, change, body, request);
      if (fast) return ok(fast);
    }
  }
  const row = await loadGame(env, gameId);
  const slow = await applySolo(env, row.id, parseState(row.state), row.state, row.version, change, body, request);
  if (!slow) throw new HttpError(409, '다른 요청과 겹쳤어요. 다시 시도해 주세요');
  return ok(slow);
}

/** 상태를 바꿔 저장한다. 저장된 행이 (버전, 상태)와 다르면 null. */
async function applySolo(
  env: Env,
  gameId: string,
  state: SoloState,
  raw: string,
  version: number,
  change: (state: SoloState, body: Record<string, unknown>) => SoloState,
  body: Record<string, unknown>,
  /** 판이 끝났을 때 solo_end와 랭킹 출처를 남길 요청 */
  request: Request,
): Promise<Response | null> {
  const wasFinished = isFinished(state);
  let next: SoloState;
  try {
    next = change(state, body);
  } catch (err) {
    if (err instanceof SoloError) throw new HttpError(409, err.message);
    throw err;
  }
  const now = Date.now();
  const finished = isFinished(next);
  const total = soloTotal(next);
  const nextRaw = JSON.stringify(next);
  const updated = await env.DB.prepare(
    `UPDATE solo_games
        SET state = ?1, version = version + 1, updated_at = ?2,
            finished_at = CASE WHEN ?3 THEN ?2 ELSE NULL END,
            total = CASE WHEN ?3 THEN ?4 ELSE NULL END
      WHERE id = ?5 AND version = ?6 AND state = ?7
  RETURNING finished_at, ranked, user_id, version, started_at`,
  )
    .bind(nextRaw, now, finished ? 1 : 0, total, gameId, version, raw)
    .first<Pick<GameRow, 'finished_at' | 'ranked' | 'user_id' | 'version' | 'started_at'>>();
  if (!updated) return null;
  if (finished && !wasFinished) {
    const bought = next.bought ? Object.values(next.bought).reduce((a, b) => a + (b ?? 0), 0) : 0;
    track(request, 'solo_end', { game: gameId, score: total, items: !!next.items, bought, ms: now - updated.started_at }, updated.user_id);
  }
  const stored = { state: nextRaw, version: updated.version };

  if (finished && updated.user_id) {
    const reward = await settleUserGame(request, env, { id: gameId }, updated.user_id, total, updated.finished_at ?? now, !!next.items);
    return json({ ...soloView(gameId, next, { ...updated, ranked: 1 }, now, stored), reward });
  }
  return json(soloView(gameId, next, updated, now, stored));
}

/** 로그인하지 않고 끝낸 판을 내 계정으로 가져와 포인트를 받는다 (끝낸 뒤 24시간 안). */
async function claimSolo(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  const row = await loadGame(env, requireGameId(body.gameId));
  const now = Date.now();
  if (row.finished_at === null || row.total === null) throw new HttpError(409, '아직 끝나지 않은 게임이에요');
  if (row.user_id && row.user_id !== user.id) throw new HttpError(409, '이미 다른 계정으로 받은 판이에요');
  if (!row.user_id) {
    if (!withinWindow(row, now)) throw new HttpError(409, '포인트를 받을 수 있는 시간이 지났어요');
    const linked = await env.DB.prepare('UPDATE solo_games SET user_id = ? WHERE id = ? AND user_id IS NULL').bind(user.id, row.id).run();
    if (!linked.meta.changes) throw new HttpError(409, '이미 다른 계정으로 받은 판이에요');
  }
  // 이니셜로 이미 등록한 판이면 랭킹은 그대로 두고 포인트만 준다.
  const reward = await settleUserGame(request, env, row, user.id, row.total, row.finished_at, !!parseState(row.state).items);
  track(request, 'solo_claim', { game: row.id, score: row.total }, user.id);
  return json({ reward });
}

/**
 * 아이템전: 다 쓴 아이템을 포인트로 한 번 더 산다. 로그인한 상태로 시작한(내 계정) 판만.
 * 포인트를 먼저 빼고, 게임에 넣지 못하면(그 사이 바뀜 등) 돌려준다.
 */
async function buySoloItem(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  const gameId = requireGameId(body.gameId);
  let row = await loadGame(env, gameId);
  if (row.user_id !== user.id) throw new HttpError(409, '로그인한 상태로 시작한 판에서만 살 수 있어요');
  try {
    soloBuy(parseState(row.state), body.item);
  } catch (err) {
    if (err instanceof SoloError) throw new HttpError(409, err.message);
    throw err;
  }
  const ok = await spendPoints(env, user.id, ITEM_BUY_COST, 'item');
  if (!ok) throw new HttpError(409, `포인트가 부족해요. 아이템은 ${ITEM_BUY_COST}포인트예요`);
  let res: Response | null = null;
  try {
    for (let i = 0; i < 2 && !res; i++) {
      if (i > 0) row = await loadGame(env, gameId);
      res = await applySolo(env, row.id, parseState(row.state), row.state, row.version, (s) => soloBuy(s, body.item), body, request);
    }
  } catch (err) {
    await grantPoints(env, user.id, ITEM_BUY_COST, 'item_refund', crypto.randomUUID());
    throw err;
  }
  if (!res) {
    await grantPoints(env, user.id, ITEM_BUY_COST, 'item_refund', crypto.randomUUID());
    throw new HttpError(409, '다른 요청과 겹쳤어요. 다시 시도해 주세요');
  }
  track(request, 'solo_buy', { game: gameId, item: body.item, cost: ITEM_BUY_COST }, user.id);
  const me = await env.DB.prepare('SELECT points FROM users WHERE id = ?').bind(user.id).first<{ points: number }>();
  return json({ ...((await res.json()) as Record<string, unknown>), balance: me?.points ?? 0 });
}

interface RankingRow {
  id: number;
  initials: string;
  score: number;
  played_at: number;
  user_id: string | null;
  items?: number;
  nickname: string | null;
  avatar: string | null;
  /** 포글 2배 패스 (이름 옆 별) */
  pogl_pass?: number | null;
}

async function submitRanking(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const gameId = requireGameId(body.gameId);
  const initialsError = validateInitials(body.initials);
  if (initialsError) throw new HttpError(400, initialsError);
  const initials = body.initials as string;

  const row = await loadGame(env, gameId);
  if (row.finished_at === null || row.total === null) throw new HttpError(409, '아직 끝나지 않은 게임이에요');
  if (row.user_id) throw new HttpError(409, '로그인한 판은 랭킹에 자동으로 올라가요');
  if (row.ranked) throw new HttpError(409, '이미 랭킹에 등록한 게임이에요');
  const now = Date.now();
  if (now - row.finished_at > RANK_WINDOW_MS) throw new HttpError(409, '랭킹 등록 시간이 지났어요');

  const [marked, inserted] = await env.DB.batch([
    env.DB.prepare('UPDATE solo_games SET ranked = 1 WHERE id = ? AND ranked = 0 AND user_id IS NULL').bind(gameId),
    env.DB.prepare(
      `INSERT INTO rankings (game_id, initials, score, played_at, created_at, items, source)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE changes() > 0
       ON CONFLICT(game_id) DO NOTHING
       RETURNING id, initials, score, played_at`,
    ).bind(gameId, initials, row.total, row.finished_at, now, parseState(row.state).items ? 1 : 0, sourceOf(request)),
  ]);
  const entry = (inserted.results as RankingRow[])[0];
  if (!marked.meta.changes || !entry) throw new HttpError(409, '이미 랭킹에 등록한 게임이에요');

  track(request, 'rank_submit', { game: gameId, score: entry.score });
  const thisWeek = weekStart(now);
  return json(
    {
      entry: {
        id: entry.id,
        initials: entry.initials,
        score: entry.score,
        playedAt: entry.played_at,
        rankAll: await rankOf(env, entry.score, 0),
        rankWeek: entry.played_at >= thisWeek ? await rankOf(env, entry.score, thisWeek) : null,
      },
    },
    201,
  );
}

async function listRankings(request: Request, url: URL, env: Env): Promise<Response> {
  const period = url.searchParams.get('period') === 'all' ? 'all' : 'week';
  const requested = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), MAX_RANKING_LIMIT) : 50;
  const now = Date.now();
  const since = period === 'week' ? weekStart(now) : 0;
  const me = await optionalUser(request, env);
  // 로그인한 사람은 가장 좋은 기록 하나만 (같은 점수면 먼저 낸 기록)
  const { results } = await env.DB.prepare(
    `WITH r AS (
       SELECT rankings.*, ROW_NUMBER() OVER (
         PARTITION BY COALESCE(user_id, 'g' || id) ORDER BY score DESC, played_at ASC, id ASC
       ) AS rn
       FROM rankings WHERE played_at >= ?1
     )
     SELECT r.id, r.initials, r.score, r.played_at, r.user_id, r.items, u.nickname, u.avatar, u.pogl_pass
       FROM r LEFT JOIN users u ON u.id = r.user_id
      WHERE r.rn = 1
      ORDER BY r.score DESC, r.played_at ASC, r.id ASC
      LIMIT ?2`,
  )
    .bind(since, limit)
    .all<RankingRow>();
  // 2배 패스 별은 포글(과 내 컴퓨터)에서 온 요청에만 알려 준다. 응답은 Origin마다 다르고 Vary: Origin이 붙는다.
  const origin = request.headers.get('Origin');
  const showPass = !!origin && isAllowedOrigin(origin, POGL_AUTH_ORIGINS);
  // 점수가 같으면 같은 순위
  let prev: RankingRow | undefined;
  let rank = 0;
  const entries = results.map((row, i) => {
    if (!prev || prev.score !== row.score) rank = i + 1;
    prev = row;
    return {
      id: row.id,
      rank,
      initials: row.user_id ? null : row.initials,
      nickname: row.user_id ? row.nickname : null,
      avatar: row.user_id ? parseAvatar(row.avatar) : null,
      mine: !!me && row.user_id === me.id,
      ...(showPass && row.user_id && row.pogl_pass ? { pass: true } : {}),
      score: row.score,
      /** 아이템전 판 (랭킹은 같이 보여 주고 옆에 아이콘) */
      items: !!row.items,
      playedAt: row.played_at,
    };
  });
  return json({
    period,
    weekStart: weekStart(now),
    weekEnd: weekEnd(now),
    entries,
  });
}

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const key = `${request.method} ${url.pathname.replace(/\/+$/, '')}`;
  switch (key) {
    case 'GET /api/health': {
      // 속도 점검용: 어느 Cloudflare 데이터센터(colo)에서 처리했는지, ?db=1이면 DB까지 걸린 시간도
      const cf = (request as Request & { cf?: { colo?: string; country?: string } }).cf;
      const out: Record<string, unknown> = { ok: true, colo: cf?.colo ?? null, country: cf?.country ?? null };
      if (url.searchParams.get('db') === '1') {
        const t = Date.now();
        await env.DB.prepare('SELECT 1').first();
        out.dbMs = Date.now() - t;
      }
      return json(out);
    }
    case 'POST /api/rooms':
      return createRoom(request, env);
    case 'POST /api/solo/start':
      return startSolo(request, env);
    case 'POST /api/solo/claim':
      return claimSolo(request, env);
    case 'POST /api/solo/roll':
      return updateSolo(request, env, (s, body) => soloRoll(s, body.held, secureRandom));
    case 'POST /api/solo/score':
      return updateSolo(request, env, (s, body) => soloScore(s, body.category));
    case 'POST /api/solo/item':
      return updateSolo(request, env, (s, body) => soloItem(s, body.item, body.item === 'flip' ? body.index : body.category), 'solo_item');
    case 'POST /api/log':
      return receiveLog(request, env, (p) => ctx.waitUntil(p));
    case 'POST /api/solo/buy':
      return buySoloItem(request, env);
    case 'GET /api/rankings':
      return listRankings(request, url, env);
    case 'POST /api/rankings':
      return submitRanking(request, env);
    default: {
      const account = accountRoute(key, request, env);
      if (account) return account;
      const solo = /^GET \/api\/solo\/([0-9a-f-]+)$/.exec(key);
      if (solo) return getSolo(env, solo[1]);
      if (key === 'GET /api/stats') return appStats(request, env);
      const ws = /^GET \/api\/rooms\/([A-Za-z0-9]+)\/ws$/.exec(key);
      if (ws) return connectRoom(request, env, ws[1].toUpperCase(), url);
      const where = /^GET \/api\/rooms\/([A-Za-z0-9]+)\/where$/.exec(key);
      if (where) return roomWhere(env, where[1].toUpperCase());
      throw new HttpError(404, '없는 주소예요');
    }
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // api.ohsangplay.com/yahchoo/… 로 들어오면 /yahchoo를 떼고 처리한다.
    request = withoutPrefix(request);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    let response: Response;
    const started = Date.now();
    try {
      response = await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        response = json({ error: err.message }, err.status);
      } else {
        console.error(err);
        ctx.waitUntil(logServerError(env, request, err));
        response = json({ error: '잠시 후 다시 시도해 주세요' }, 500);
      }
    }
    const evs = takeEvents(request);
    if (evs.length) ctx.waitUntil(writeEvents(env, evs));
    // WebSocket 연결 응답(101)은 그대로 돌려준다.
    if (response.status === 101 || response.webSocket) return response;
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    // 서버 안에서 걸린 시간(주로 데이터베이스 왕복). 느려질 때 원인을 찾는 데 쓴다.
    response.headers.set('Server-Timing', `app;dur=${Date.now() - started}`);
    return response;
  },

  /**
   * 하루에 한 번: 어제(한국 시간) 사용 기록 집계 → 끝내지 않고 버려진 혼자 하기 판 기록 →
   * 오래된 혼자 하기 게임·만료된 로그인·90일 지난 사용 기록 정리.
   */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await dailyJob(env, Date.now());
  },
} satisfies ExportedHandler<Env>;

/** 매일 정리 (테스트에서도 부른다) */
export async function dailyJob(env: Env, now: number): Promise<void> {
  const cutoff = now - GAME_RETENTION_MS;
  // 지우기 전에, 끝내지 않은 혼자 하기 판을 '중도 포기'로 남긴다 (몇 칸까지 채웠는지).
  const { results: dropped } = await env.DB.prepare(
    'SELECT id, state, user_id, started_at, updated_at FROM solo_games WHERE updated_at < ? AND finished_at IS NULL LIMIT 2000',
  )
    .bind(cutoff)
    .all<{ id: string; state: string; user_id: string | null; started_at: number; updated_at: number }>();
  if (dropped.length) {
    await writeEvents(
      env,
      dropped.map((g) => {
        let filled = 0;
        let items = false;
        try {
          const st = parseState(g.state);
          filled = Object.values(st.sheet).filter((v) => v !== null && v !== undefined).length;
          items = !!st.items;
        } catch {
          // 상태를 못 읽으면 0칸
        }
        return { name: 'solo_abandon', at: g.updated_at, userId: g.user_id, data: { game: g.id, filled, items, ms: g.updated_at - g.started_at } };
      }),
    );
  }
  const yesterday = kstDay(now) - 86_400_000;
  await env.DB.batch(aggregateStatements(env, yesterday));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM solo_games WHERE updated_at < ?').bind(cutoff),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM events WHERE at < ?').bind(now - EVENT_RETENTION_MS),
    env.DB.prepare('DELETE FROM error_log WHERE at < ?').bind(now - 7 * 86_400_000),
  ]);
}

/** 예상 못 한 서버 오류: error_log(7일)와 사용 기록에 남긴다. */
async function logServerError(env: Env, request: Request, err: unknown): Promise<void> {
  const e = err instanceof Error ? err : new Error(String(err));
  const place = `${request.method} ${new URL(request.url).pathname}`;
  try {
    await env.DB.prepare('INSERT INTO error_log (at, place, message, stack) VALUES (?, ?, ?, ?)')
      .bind(Date.now(), place, e.message.slice(0, 500), (e.stack ?? '').slice(0, 1500))
      .run();
  } catch {
    // 무시
  }
  await writeEvents(env, [{ name: 'server_error', client: clientOf(request), data: { place, msg: e.message.slice(0, 200) } }]);
}
