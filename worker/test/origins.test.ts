import { describe, expect, it } from 'vitest';
import { isAllowedOrigin, rankingSource } from '../src/origins';

// wrangler.toml의 ALLOWED_ORIGINS와 같은 값
const LIST =
  'https://yahchoo.ohsangplay.com,https://yahchoo.github.io,http://localhost,http://127.0.0.1,https://localhost,capacitor://localhost,https://*.poglusercontent.com';

describe('허용 출처', () => {
  it('기존 웹·앱 주소는 그대로 통과한다', () => {
    for (const origin of [
      'https://yahchoo.ohsangplay.com',
      'https://yahchoo.github.io',
      'https://localhost',
      'capacitor://localhost',
      'http://localhost',
      'http://localhost:4321',
      'http://127.0.0.1:45895',
    ]) {
      expect(isAllowedOrigin(origin, LIST), origin).toBe(true);
    }
  });

  it('Pogl 게임 주소(g-<id>.poglusercontent.com)를 통과시킨다', () => {
    expect(isAllowedOrigin('https://g-abc123.poglusercontent.com', LIST)).toBe(true);
    expect(isAllowedOrigin('https://G-ABC123.poglusercontent.com', LIST)).toBe(true);
  });

  it('비슷하게 꾸민 주소는 막는다', () => {
    for (const origin of [
      'https://poglusercontent.com',
      'https://evilpoglusercontent.com',
      'https://g-1.poglusercontent.com.evil.com',
      'https://a.b.poglusercontent.com',
      'http://g-1.poglusercontent.com',
      'https://g-1.poglusercontent.com:8443',
      'https://g-1.poglusercontent.com/',
      'http://127.0.0.1.evil.com',
      'http://127.0.0.1:80.evil.com',
      'http://127.0.0.1:',
      'http://localhost.evil.com',
      'http://localhost:abc',
      'https://yahchoo.ohsangplay.com.evil.com',
      'null',
    ]) {
      expect(isAllowedOrigin(origin, LIST), origin).toBe(false);
    }
  });

  it('목록이 비어 있으면 모두 막는다', () => {
    expect(isAllowedOrigin('https://yahchoo.ohsangplay.com', undefined)).toBe(false);
    expect(isAllowedOrigin('https://g-1.poglusercontent.com', '')).toBe(false);
  });
});

describe('랭킹 출처', () => {
  it('웹·Pogl은 Origin으로 판단한다', () => {
    expect(rankingSource('https://g-abc.poglusercontent.com', null)).toBe('pogl');
    expect(rankingSource('https://g-abc.poglusercontent.com', 'ios')).toBe('pogl');
    expect(rankingSource('https://yahchoo.ohsangplay.com', 'mweb')).toBe('web');
    expect(rankingSource('https://yahchoo.github.io', 'web')).toBe('web');
  });
  it('앱은 X-Client의 플랫폼으로 판단한다', () => {
    expect(rankingSource('capacitor://localhost', 'ios')).toBe('ios');
    expect(rankingSource('https://localhost', 'android')).toBe('android');
    expect(rankingSource(null, 'android')).toBe('android');
  });
  it('알 수 없으면 unknown', () => {
    expect(rankingSource('http://127.0.0.1:5173', 'web')).toBe('unknown');
    expect(rankingSource('https://evil.com', 'ios')).toBe('unknown');
    expect(rankingSource(null, null)).toBe('unknown');
  });
});
