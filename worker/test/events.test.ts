import { describe, expect, it } from 'vitest';
import { dayLabel, kstDay, parseClientTag, receiveLog, track, takeEvents } from '../src/events';
import type { Env } from '../src/index';

/** batch에 들어온 문장만 모으는 가짜 DB */
function fakeEnv() {
  const calls: { sql: string; args: unknown[] }[][] = [];
  const DB = {
    prepare(sql: string) {
      return {
        sql,
        args: [] as unknown[],
        bind(...args: unknown[]) {
          this.args = args;
          return this;
        },
      };
    },
    async batch(stmts: { sql: string; args: unknown[] }[]) {
      calls.push(stmts.map((s) => ({ sql: s.sql, args: s.args })));
      return [];
    },
  };
  return { env: { DB } as unknown as Env, calls };
}

const DEV = '0f8c2d3e-1111-4222-8333-944445555666';

describe('parseClientTag', () => {
  it('맞는 값만 받는다', () => {
    expect(parseClientTag(`${DEV}|ios|1.0.3`, 'KR')).toEqual({ device: DEV, platform: 'ios', ver: '1.0.3', country: 'KR' });
  });
  it('이상한 값은 버린다', () => {
    expect(parseClientTag('x|pc|1.0 ; drop', 'kr')).toEqual({ device: null, platform: null, ver: null, country: null });
    expect(parseClientTag(null)).toEqual({ device: null, platform: null, ver: null, country: null });
  });
});

describe('kstDay', () => {
  it('한국 시간 자정 기준으로 자른다', () => {
    // 2026-12-13 00:30 KST = 2026-12-12 15:30 UTC
    const t = Date.UTC(2026, 11, 12, 15, 30);
    expect(dayLabel(kstDay(t))).toBe('2026-12-13');
    // 2026-12-12 23:59 KST
    expect(dayLabel(kstDay(Date.UTC(2026, 11, 12, 14, 59)))).toBe('2026-12-12');
  });
});

describe('track / takeEvents', () => {
  it('요청 하나에 모았다가 기기 정보를 붙여 꺼낸다', () => {
    const req = new Request('https://x/api/solo/start', { headers: { 'X-Client': `${DEV}|android|1.0.3` } });
    track(req, 'solo_start', { items: true }, 'u1');
    const evs = takeEvents(req);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ name: 'solo_start', userId: 'u1', client: { device: DEV, platform: 'android' } });
    expect(takeEvents(req)).toHaveLength(0);
  });
});

describe('receiveLog', () => {
  const post = (body: unknown) => new Request('https://x/api/log', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });

  it('이벤트와 기기 기록을 한 번에 저장한다', async () => {
    const { env, calls } = fakeEnv();
    const waits: Promise<unknown>[] = [];
    const now = Date.now();
    const res = await receiveLog(
      post({ c: `${DEV}|mweb|web`, e: [{ n: 'app_open', t: now - 1000, x: { invite: true } }, { n: 'screen', t: now, x: { s: 'home' } }] }),
      env,
      (p) => waits.push(p),
    );
    await Promise.all(waits);
    expect(await res.json()).toEqual({ ok: true, n: 2 });
    expect(calls).toHaveLength(1);
    const [a, b, dev] = calls[0];
    expect(a.sql).toContain('INSERT INTO events');
    expect(a.args).toEqual([now - 1000, 'app_open', 'client', DEV, null, 'mweb', 'web', null, '{"invite":true}']);
    expect(b.args[1]).toBe('screen');
    expect(dev.sql).toContain('INSERT INTO devices');
  });

  it('이름이 이상하거나 시각이 터무니없으면 거른다/고친다', async () => {
    const { env, calls } = fakeEnv();
    const waits: Promise<unknown>[] = [];
    const res = await receiveLog(
      post({ c: `${DEV}|web|web`, e: [{ n: 'DROP TABLE', t: 1 }, { n: 'screen', t: 1, x: [1] }, 'x'] }),
      env,
      (p) => waits.push(p),
    );
    await Promise.all(waits);
    expect(await res.json()).toEqual({ ok: true, n: 1 });
    const [ev] = calls[0];
    expect(ev.args[1]).toBe('screen');
    expect(ev.args[0]).toBeGreaterThan(Date.now() - 5000); // 하루보다 오래된 시각은 받은 시각으로
    expect(ev.args[8]).toBeNull(); // 배열 상세는 버림
  });

  it('기기 ID가 없거나 JSON이 아니면 400', async () => {
    const { env } = fakeEnv();
    await expect(receiveLog(post({ c: 'nope', e: [] }), env, () => {})).rejects.toMatchObject({ status: 400 });
    await expect(receiveLog(post('{oops'), env, () => {})).rejects.toMatchObject({ status: 400 });
  });

  it('한 번에 50개까지만', async () => {
    const { env, calls } = fakeEnv();
    const waits: Promise<unknown>[] = [];
    const e = Array.from({ length: 80 }, () => ({ n: 'screen' }));
    const res = await receiveLog(post({ c: `${DEV}|web|web`, e }), env, (p) => waits.push(p));
    await Promise.all(waits);
    expect(await res.json()).toEqual({ ok: true, n: 50 });
    expect(calls[0]).toHaveLength(51); // 이벤트 50 + 기기 1
  });
});

describe('Pogl 플랫폼', () => {
  it('pogl을 플랫폼으로 받는다', () => {
    expect(parseClientTag('device-123456|pogl|web').platform).toBe('pogl');
  });
});
