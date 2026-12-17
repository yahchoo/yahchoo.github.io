import { describe, expect, it } from 'vitest';
import { attendStreak } from '../src/account';

// 2026-12-17 13:00 한국 시간
const NOW = Date.UTC(2026, 11, 17, 4, 0, 0);
const set = (...d: string[]) => new Set(d);

describe('attendStreak', () => {
  it('처음이면 0일, 오늘 안 함', () => {
    expect(attendStreak(set(), NOW)).toEqual({ today: false, streak: 0 });
  });
  it('어제까지 이어졌으면 어제부터 센다', () => {
    expect(attendStreak(set('2026-12-16', '2026-12-15', '2026-12-13'), NOW)).toEqual({ today: false, streak: 2 });
  });
  it('오늘 했으면 오늘부터 센다', () => {
    expect(attendStreak(set('2026-12-17', '2026-12-16'), NOW)).toEqual({ today: true, streak: 2 });
  });
  it('하루 빠지면 끊긴다', () => {
    expect(attendStreak(set('2026-12-15', '2026-12-14'), NOW)).toEqual({ today: false, streak: 0 });
  });
  it('한국 시간 자정 기준 (UTC로는 전날 15시)', () => {
    const justAfterMidnight = Date.UTC(2026, 11, 16, 15, 5); // 12-17 00:05 KST
    expect(attendStreak(set('2026-12-16'), justAfterMidnight)).toEqual({ today: false, streak: 1 });
  });
});
