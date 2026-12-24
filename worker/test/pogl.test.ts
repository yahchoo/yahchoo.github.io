/// <reference types="vite/client" />
// Pogl: 자동 계정, 2배 규칙, 랭킹 출처를 실제 로컬 D1(wrangler getPlatformProxy)에서 확인한다.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';

// Durable Object 모듈은 Workers 안에서만 불러올 수 있다
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

import { hashToken } from '../src/auth';
import { attachAccount, createRoom, join, viewFor } from '../src/match';
import worker, { type Env } from '../src/index';

const migrations = import.meta.glob<string>('../migrations/*.sql', { query: '?raw', import: 'default', eager: true });
const POGL = 'https://g-test.poglusercontent.com';
const ALLOWED = 'https://yahchoo.ohsangplay.com,http://localhost,http://127.0.0.1,https://localhost,capacitor://localhost,https://*.poglusercontent.com';
const KEY_A = 'a'.repeat(64);

let env: Env;
let dispose: () => Promise<void>;

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: 'test/pogl.wrangler.toml', persist: false });
  dispose = proxy.dispose;
  env = { DB: proxy.env.DB, ALLOWED_ORIGINS: ALLOWED } as unknown as Env;
  for (const file of Object.keys(migrations).sort()) {
    const sql = migrations[file].replace(/--.*$/gm, '');
    for (const stmt of sql.split(';').map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(stmt).run();
  }
}, 60_000);

afterAll(async () => {
  await dispose?.();
});

interface Call {
  body?: unknown;
  token?: string;
  origin?: string | null;
  client?: string;
}

async function call(path: string, { body, token, origin = POGL, client }: Call = {}) {
  const headers: Record<string, string> = {};
  if (origin) headers.Origin = origin;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (client) headers['X-Client'] = client;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const res = await worker.fetch(
    new Request(`https://api.example.test${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }) as never,
    env,
    ctx,
  );
  await Promise.all(waits);
  return { status: res.status, headers: res.headers, data: (await res.json()) as any };
}

async function login(key: string, origin = POGL) {
  const res = await call('/api/auth/pogl', { body: { key }, origin });
  expect(res.status).toBe(200);
  return res.data.token as string;
}

/** 로그인한 계정의 '점수 포인트' 기록을 하나 만든다 (2배의 대상) */
async function finishedGame(token: string, ref: string, amount = 20) {
  const me = await env.DB.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).first<{ user_id: string }>();
  await env.DB.prepare("INSERT INTO point_log (user_id, amount, reason, ref, created_at) VALUES (?, ?, 'solo', ?, ?)")
    .bind(me!.user_id, amount, ref, Date.now())
    .run();
}

const double = (token: string, ref: string, pass?: unknown) => call('/api/points/double', { token, body: { kind: 'solo', ref, pass } });

describe('POST /api/auth/pogl', () => {
  it('같은 key면 같은 계정, key 원본은 저장하지 않는다', async () => {
    const first = await call('/api/auth/pogl', { body: { key: KEY_A } });
    const again = await call('/api/auth/pogl', { body: { key: KEY_A } });
    expect(first.status).toBe(200);
    expect(first.headers.get('Access-Control-Allow-Origin')).toBe(POGL);
    expect(again.data.me.nickname).toBe(first.data.me.nickname);
    expect(again.data.token).not.toBe(first.data.token);
    const users = await env.DB.prepare("SELECT google_sub FROM users WHERE google_sub LIKE 'pogl:%'").all<{ google_sub: string }>();
    expect(users.results).toHaveLength(1);
    expect(users.results[0].google_sub).toMatch(/^pogl:[0-9a-f]{64}$/);
    const dump = JSON.stringify([
      (await env.DB.prepare('SELECT * FROM users').all()).results,
      (await env.DB.prepare('SELECT * FROM events').all()).results,
    ]);
    expect(dump).not.toContain(KEY_A);
    expect(dump).toContain('\\"provider\\":\\"pogl\\"');
  });

  it('Pogl과 내 컴퓨터에서 온 요청만 받는다', async () => {
    for (const origin of ['http://127.0.0.1:41234', 'http://localhost:5173']) await login('b'.repeat(64), origin);
    for (const origin of ['https://yahchoo.ohsangplay.com', 'https://localhost', 'capacitor://localhost', 'https://a.b.poglusercontent.com', 'https://evil.com', null]) {
      const res = await call('/api/auth/pogl', { body: { key: KEY_A }, origin });
      expect(res.status, String(origin)).toBe(403);
    }
  });

  it('key 모양이 아니면 거절', async () => {
    for (const key of [undefined, 123, 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(65)]) {
      expect((await call('/api/auth/pogl', { body: { key } })).status, String(key)).toBe(400);
    }
  });
});

describe('Pogl 2배', () => {
  it('패스가 없으면 하루 1번, 패스가 있으면 합쳐서 하루 5번', async () => {
    const token = await login('c'.repeat(64));
    for (let i = 0; i < 7; i++) await finishedGame(token, `c${i}`);
    const free = await double(token, 'c0');
    expect(free.status).toBe(200);
    expect(free.data.double).toEqual({ limit: 5, left: 4, used: 1 });
    expect((await double(token, 'c1')).status).toBe(429);
    // true가 아닌 값은 패스로 치지 않는다
    expect((await double(token, 'c1', 'true')).status).toBe(429);
    for (let i = 1; i < 5; i++) expect((await double(token, `c${i}`, true)).status).toBe(200);
    expect((await double(token, 'c5', true)).status).toBe(429);
    expect((await double(token, 'c0', true)).status).toBe(409);
    const me = await call('/api/me', { token });
    expect(me.data.me.double).toEqual({ limit: 5, left: 0, used: 5 });
    expect(me.data.me.points).toBe(100);
  });

  it('동시에 여러 번 눌러도 넘지 않는다', async () => {
    const free = await login('d'.repeat(64));
    for (let i = 0; i < 8; i++) await finishedGame(free, `d${i}`);
    const a = await Promise.all(Array.from({ length: 8 }, (_, i) => double(free, `d${i}`)));
    expect(a.filter((r) => r.status === 200)).toHaveLength(1);
    const b = await Promise.all(Array.from({ length: 8 }, (_, i) => double(free, `d${i}`, true)));
    expect(b.filter((r) => r.status === 200)).toHaveLength(4);
    expect((await call('/api/me', { token: free })).data.me.points).toBe(100);
  });

  it('다른 로그인 계정은 pass와 상관없이 기존처럼 하루 5번', async () => {
    env.DEV_LOGIN = '1';
    const res = await worker.fetch(
      new Request('http://localhost/api/auth/dev', { method: 'POST', body: JSON.stringify({ sub: 'tester' }) }) as never,
      env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    const { token } = (await res.json()) as { token: string };
    for (let i = 0; i < 6; i++) await finishedGame(token, `e${i}`);
    for (let i = 0; i < 5; i++) expect((await double(token, `e${i}`)).status).toBe(200);
    expect((await double(token, 'e5')).status).toBe(429);
  });
});

describe('랭킹 출처', () => {
  const CATS = ['ones', 'twos', 'threes', 'fours', 'fives', 'sixes', 'choice', 'fourKind', 'fullHouse', 'smallStraight', 'largeStraight', 'yacht'];
  async function play(opts: Call) {
    let { data } = await call('/api/solo/start', { ...opts, body: {} });
    for (const category of CATS) {
      data = (await call('/api/solo/roll', { ...opts, body: { gameId: data.gameId, held: [false, false, false, false, false], sync: data.sync } })).data;
      data = (await call('/api/solo/score', { ...opts, body: { gameId: data.gameId, category, sync: data.sync } })).data;
    }
    expect(data.finished).toBe(true);
    return data;
  }
  const sourceOf = async (gameId: string) =>
    (await env.DB.prepare('SELECT source FROM rankings WHERE game_id = ?').bind(gameId).first<{ source: string }>())?.source;

  it('로그인한 판, 이니셜 등록, 포인트 받기 모두 출처를 남기고 응답에는 내보내지 않는다', async () => {
    const token = await login('f'.repeat(64));
    const linked = await play({ token });
    expect(await sourceOf(linked.gameId)).toBe('pogl');

    const anon = await play({ origin: 'https://yahchoo.ohsangplay.com' });
    const submitted = await call('/api/rankings', { origin: 'https://yahchoo.ohsangplay.com', body: { gameId: anon.gameId, initials: 'ABC' } });
    expect(submitted.status).toBe(201);
    expect(await sourceOf(anon.gameId)).toBe('web');

    const app = await play({ origin: 'capacitor://localhost', client: 'device-123456|ios|1.0' });
    await call('/api/solo/claim', { token, origin: 'capacitor://localhost', client: 'device-123456|ios|1.0', body: { gameId: app.gameId } });
    expect(await sourceOf(app.gameId)).toBe('ios');

    const list = await call('/api/rankings?period=all');
    expect(JSON.stringify([list.data, submitted.data, linked])).not.toContain('source');
  }, 30_000);
});

describe('2배 패스 별 표시', () => {
  const WEB = 'https://yahchoo.ohsangplay.com';
  const setPass = (token: string, owned: unknown) => call('/api/me/pass', { token, body: { owned } });
  const flagOf = async (token: string) =>
    (
      await env.DB.prepare('SELECT u.pogl_pass, u.updated_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
        .bind(await hashToken(token))
        .first<{ pogl_pass: number; updated_at: number }>()
    )!;

  async function devToken(sub: string) {
    env.DEV_LOGIN = '1';
    const res = await worker.fetch(
      new Request('http://localhost/api/auth/dev', { method: 'POST', body: JSON.stringify({ sub }) }) as never,
      env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    return (await res.json()) as { token: string; me: Record<string, unknown> };
  }

  it('포글 계정은 켜고 끌 수 있고, 값이 같으면 다시 쓰지 않는다', async () => {
    const token = await login('1'.repeat(64));
    expect((await call('/api/me', { token })).data.me.pass).toBe(false);
    expect((await setPass(token, true)).data).toEqual({ pass: true });
    expect((await call('/api/me', { token })).data.me.pass).toBe(true);
    const before = await flagOf(token);
    await new Promise((r) => setTimeout(r, 5));
    await setPass(token, true);
    expect(await flagOf(token)).toEqual(before);
    await setPass(token, false);
    expect((await flagOf(token)).pogl_pass).toBe(0);
    for (const owned of [undefined, 1, 'true']) expect((await setPass(token, owned)).status, String(owned)).toBe(400);
    // 별 표시 값은 2배 횟수 규칙에 영향이 없다
    await setPass(token, true);
    for (let i = 0; i < 2; i++) await finishedGame(token, `p${i}`);
    expect((await double(token, 'p0')).status).toBe(200);
    expect((await double(token, 'p1')).status).toBe(429);
  });

  it('로그인하지 않았거나 구글·dev 계정이면 거절, 내 정보에도 pass가 없다', async () => {
    expect((await call('/api/me/pass', { body: { owned: true } })).status).toBe(401);
    const dev = await devToken('passer');
    expect(dev.me).not.toHaveProperty('pass');
    expect((await setPass(dev.token, true)).status).toBe(403);
    // 구글 계정(sub이 숫자)
    const now = Date.now();
    await env.DB.prepare("INSERT INTO users (id, google_sub, nickname, avatar, created_at, updated_at) VALUES ('g1', '1234567890', '구글', '{}', ?, ?)")
      .bind(now, now)
      .run();
    const token = 'g'.repeat(43);
    await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'g1', ?, ?)")
      .bind(await hashToken(token), now, now + 60_000)
      .run();
    expect((await setPass(token, true)).status).toBe(403);
    expect((await call('/api/me', { token })).data.me).not.toHaveProperty('pass');
    expect((await flagOf(token)).pogl_pass).toBe(0);
  });

  it('랭킹의 pass는 포글과 내 컴퓨터에서 온 요청에만 보낸다', async () => {
    const token = await login('2'.repeat(64));
    await setPass(token, true);
    const me = await env.DB.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).first<{ user_id: string }>();
    await env.DB.prepare("INSERT INTO rankings (game_id, initials, score, played_at, created_at, user_id) VALUES ('pass-game', '', 999, ?1, ?1, ?2)")
      .bind(Date.now(), me!.user_id)
      .run();
    const top = async (origin: string | null) => (await call('/api/rankings?period=all', { origin })).data.entries[0];
    for (const origin of [POGL, 'http://localhost:5173', 'http://127.0.0.1:41234']) {
      expect((await top(origin)).pass, origin).toBe(true);
    }
    for (const origin of [WEB, 'https://yahchoo.github.io', 'capacitor://localhost', 'https://localhost', null]) {
      expect(await top(origin), String(origin)).not.toHaveProperty('pass');
    }
    await setPass(token, false);
    expect(await top(POGL)).not.toHaveProperty('pass');
  });

  it('방 화면에는 패스가 있는 사람에게만 pass가 붙는다', () => {
    const s = createRoom('K7Q2', '1v1', 1);
    join(s, { name: 'A', newId: 'a' }, 1);
    join(s, { name: 'B', newId: 'b' }, 1);
    attachAccount(s, 'a', 'u1', null, 2, true);
    attachAccount(s, 'b', 'u2', null, 2);
    const [a, b] = viewFor(s, null, 2).players;
    expect(a.pass).toBe(true);
    expect(b).not.toHaveProperty('pass');
    // 다시 인증할 때 없어졌으면 뺀다
    attachAccount(s, 'a', 'u1', null, 3, false);
    expect(viewFor(s, 'b', 3).players[0]).not.toHaveProperty('pass');
  });
});

describe('2배 패스 리포트', () => {
  const setPass = (token: string, body: unknown) => call('/api/me/pass', { token, body, client: 'device-12345|pogl|web' });
  const stats = async () => {
    env.STATS_KEY = 'stats-key';
    return (await call('/api/stats?days=2', { token: 'stats-key' })).data.counts as { ev: string; mode: string | null; k: string | null; n: number }[];
  };
  const sum = (rows: Awaited<ReturnType<typeof stats>>, ev: string, k?: string, mode?: string) =>
    rows.reduce((a, c) => a + (c.ev === ev && (k === undefined || c.k === k) && (mode === undefined || c.mode === mode) ? c.n : 0), 0);

  it('구매는 계정마다 한 번, 구매 뒤의 판만 구매자의 플레이로, 테스트 계정은 뺀다', async () => {
    const before = await stats();
    const [buyer, tester, other] = [await login('c1'.repeat(32)), await login('c2'.repeat(32)), await login('c3'.repeat(32))];
    // 만든 사람: 판도 구매도 세지 않는다
    expect((await setPass(tester, { owned: true, test: true })).status).toBe(200);
    expect((await call('/api/me', { token: tester })).data.me).toMatchObject({ pass: true, passTest: true });
    await finishedGame(tester, 'r-t1');
    // 산 사람: 사기 전 1판, 산 뒤 2판
    await finishedGame(buyer, 'r-b1');
    await new Promise((r) => setTimeout(r, 5));
    await setPass(buyer, { owned: true, test: false });
    await setPass(buyer, { owned: false, test: false });
    await setPass(buyer, { owned: true });
    await finishedGame(buyer, 'r-b2');
    await finishedGame(buyer, 'r-b3');
    await finishedGame(other, 'r-o1');
    const after = await stats();
    const diff = (ev: string, k?: string, mode?: string) => sum(after, ev, k, mode) - sum(before, ev, k, mode);
    expect(diff('pass_sale')).toBe(1);
    expect(diff('pass_sale', '1')).toBe(1);
    expect(diff('pass_play', 'pass', 'solo')).toBe(2);
    expect(diff('pass_user', 'pass')).toBe(1);
    expect(diff('pass_play', 'none')).toBe(2);
    expect(diff('pass_user', 'none')).toBe(2);
    expect((await setPass(buyer, { owned: true, test: 'x' })).status).toBe(400);
  });
});
