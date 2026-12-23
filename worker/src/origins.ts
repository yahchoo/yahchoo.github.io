/**
 * 웹 출처(Origin) 허용 목록 검사.
 *
 * ALLOWED_ORIGINS는 쉼표로 이은 목록이다. 항목 모양은 세 가지:
 * - `https://yahchoo.ohsangplay.com`, `capacitor://localhost` : 정확히 같은 출처만
 * - `http://localhost`, `http://127.0.0.1`, `https://localhost` : 숫자 포트가 붙은 것도 (개발용, Pogl 자동 검사도 127.0.0.1:포트에서 연다)
 * - `https://*.poglusercontent.com` : 그 도메인의 하위 도메인 한 칸 (Pogl은 게임마다 g-<id>.poglusercontent.com)
 */
export function isAllowedOrigin(origin: string, allowedList: string | undefined): boolean {
  const allowed = (allowedList ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return allowed.some((entry) => matchesEntry(origin, entry));
}

/** 포트가 붙어도 되는 항목 */
const LOCAL_ENTRY = /:\/\/(localhost|127\.0\.0\.1)$/;

function matchesEntry(origin: string, entry: string): boolean {
  if (origin === entry) return true;
  if (LOCAL_ENTRY.test(entry) && origin.startsWith(`${entry}:`)) return /^\d+$/.test(origin.slice(entry.length + 1));

  const wildcard = /^(https?):\/\/\*\.([a-z0-9.-]+)$/i.exec(entry);
  if (!wildcard) return false;
  const [, scheme, domain] = wildcard;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== `${scheme.toLowerCase()}:` || url.port !== '' || origin.toLowerCase() !== url.origin) return false;
  const suffix = `.${domain.toLowerCase()}`;
  const host = url.hostname;
  if (!host.endsWith(suffix)) return false;
  // 하위 도메인 한 칸만 (a.b.poglusercontent.com은 안 됨)
  return /^[a-z0-9-]+$/.test(host.slice(0, -suffix.length));
}

/** Pogl은 게임마다 다른 하위 도메인(g-<id>.poglusercontent.com)에서 게임을 실행한다 */
export const POGL_ORIGIN = 'https://*.poglusercontent.com';

/** Pogl 전용 계정(POST /api/auth/pogl)을 만들 수 있는 주소: Pogl과 내 컴퓨터(Pogl 자동 검사·개발) */
export const POGL_AUTH_ORIGINS = `${POGL_ORIGIN},http://localhost,http://127.0.0.1`;

/** 우리 웹 사이트 주소 */
const WEB_ORIGINS = 'https://yahchoo.ohsangplay.com,https://yahchoo.github.io';
/** 앱(Capacitor) 안 화면의 주소: iOS, 안드로이드 */
const APP_ORIGINS = ['capacitor://localhost', 'https://localhost'];

export type RankingSource = 'web' | 'pogl' | 'ios' | 'android' | 'unknown';

/**
 * 랭킹 기록이 어디서 왔는지 (DB에만 남기고 화면·API에는 내보내지 않는다).
 * 웹·Pogl은 Origin으로, 앱은 X-Client의 플랫폼으로 판단한다.
 */
export function rankingSource(origin: string | null, platform: string | null): RankingSource {
  if (origin && isAllowedOrigin(origin, POGL_ORIGIN)) return 'pogl';
  if (origin && isAllowedOrigin(origin, WEB_ORIGINS)) return 'web';
  if ((!origin || APP_ORIGINS.includes(origin)) && (platform === 'ios' || platform === 'android')) return platform;
  return 'unknown';
}
