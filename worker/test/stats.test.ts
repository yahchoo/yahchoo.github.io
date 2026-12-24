import { describe, expect, it } from 'vitest';
import { mapEvent } from '../src/stats';

describe('mapEvent (리포트 칸으로 바꾸기)', () => {
  it('공통 이벤트: 실행·시작·끝', () => {
    expect(mapEvent('app_open', { invite: true })).toEqual([{ ev: 'open', mode: 'invite' }]);
    expect(mapEvent('solo_start', { items: true })).toEqual([{ ev: 'game_start', mode: 'solo', game: 'item' }]);
    expect(mapEvent('solo_end', { score: 212, ms: 4 * 60_000, items: false })).toEqual([
      { ev: 'game_end', mode: 'solo', game: 'basic', k: '3-5' },
      { ev: 'solo_score', mode: 'solo', game: 'basic', k: '200-249' },
    ]);
    expect(mapEvent('match_start', { mode: '2v2', items: true, players: 4 })).toEqual([{ ev: 'game_start', mode: 'match', game: '2v2+item', k: '4' }]);
    expect(mapEvent('match_end', { mode: '1v1', reason: 'idle' })).toEqual([{ ev: 'game_end', mode: 'match', game: '1v1', k: 'idle' }]);
  });
  it('화면 머문 시간은 앞 화면 기준', () => {
    expect(mapEvent('screen', { s: 'game', from: 'home', stayMs: 25_000 })).toEqual([
      { ev: 'screen', mode: 'game' },
      { ev: 'stay', mode: 'home', k: '10-30s' },
    ]);
  });
  it('방 코드·점수 원본 같은 값은 칸에 들어가지 않는다', () => {
    const rows = mapEvent('match_drop', { code: 'ABCD', mode: '1v1', filled: 5 });
    expect(JSON.stringify(rows)).not.toContain('ABCD');
    expect(rows).toEqual([{ ev: 'match_drop', mode: 'match', game: '1v1', k: '4-7' }]);
  });
  it('모르는 이벤트는 이름 그대로', () => {
    expect(mapEvent('rank_submit', { score: 300 })).toEqual([{ ev: 'rank_submit' }]);
  });
});

describe('Pogl 기록', () => {
  it('2배 패스 이벤트', () => {
    expect(mapEvent('pass_offer', { where: 'result', test: false })).toEqual([{ ev: 'pass_offer', mode: 'result' }]);
    expect(mapEvent('pass_buy', { ok: true, test: false })).toEqual([{ ev: 'pass_buy', k: 'ok' }]);
    expect(mapEvent('pass_buy', { ok: true, test: null })).toEqual([{ ev: 'pass_buy', k: 'ok' }]);
    expect(mapEvent('pass_buy', { ok: false, test: false })).toEqual([{ ev: 'pass_buy', k: 'no' }]);
    expect(mapEvent('double_free', { kind: 'solo', test: false })).toEqual([{ ev: 'double_free', mode: 'solo' }]);
    expect(mapEvent('double_pass', { kind: 'match', test: false })).toEqual([{ ev: 'double_pass', mode: 'match' }]);
    expect(mapEvent('pass_sale', { games: 3 })).toEqual([{ ev: 'pass_sale', k: '2-4' }]);
  });
  it('만든 사람의 테스트와 전체 공개 전 기록은 test로 나눈다', () => {
    expect(mapEvent('pass_buy', { ok: true, test: true })).toEqual([{ ev: 'pass_buy', k: 'test' }]);
    expect(mapEvent('pass_buy', { ok: true })).toEqual([{ ev: 'pass_buy', k: 'test' }]);
    expect(mapEvent('pass_offer', { where: 'result' })).toEqual([{ ev: 'pass_offer', mode: 'test' }]);
    expect(mapEvent('double_pass', { kind: 'solo', test: true })).toEqual([{ ev: 'double_pass', mode: 'test' }]);
  });
});
