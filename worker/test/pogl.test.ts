/// <reference types="vite/client" />
// Pogl: 자동 계정, 2배 규칙, 랭킹 출처를 실제 로컬 D1(wrangler getPlatformProxy)에서 확인한다.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';

// Durable Object 모듈은 Workers 안에서만 불러올 수 있다
vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

import { hashToken } from '../src/auth';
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
