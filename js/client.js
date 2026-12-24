// 사용 기록에 붙이는 기기 정보: 기기 ID(이 기기에서 만든 무작위 값, 광고 ID와 무관) · 플랫폼 · 앱 버전.
// 서버 요청 헤더(X-Client)와 같이 하기 WebSocket 주소(c=)로 보낸다.
import { native } from './native.js';
import { POGL } from './flag.js';

const KEY = 'yacht.did';

function makeId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
}

let device = null;
try {
  device = localStorage.getItem(KEY);
  if (!device || !/^[A-Za-z0-9-]{8,40}$/.test(device)) {
    device = makeId();
    localStorage.setItem(KEY, device);
  }
} catch {
  // 저장소를 못 쓰면 이번 실행 동안만 쓰는 ID
  device = device || makeId();
}

export const platform = POGL
  ? 'pogl'
  : native
  ? native.platform
  : /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform))
    ? 'mweb'
    : 'web';

let version = native ? '' : 'web';
/** 앱 버전을 읽어 둔다 (앱만, 비동기). 다 읽으면 끝나는 Promise. */
export const versionReady = native
  ? native.App.getInfo()
      .then((info) => {
        version = String(info?.version ?? '').slice(0, 16);
      })
      .catch(() => {})
  : Promise.resolve();

export function deviceId() {
  return device;
}

/** "기기ID|플랫폼|버전" */
export function clientTag() {
  return `${device}|${platform}|${version}`;
}
