// 화면에서 남기는 사용 기록과 오류. 모았다가 묶어서 보내고, 화면을 닫을 때 남은 것을 한 번에 보낸다.
// 게임 결과·아이템 같은 기록은 서버가 직접 남기므로, 여기서는 화면 이동·버튼·오류·연결 상태만 보낸다.
import { apiBase } from './net.js';
import { clientTag, versionReady } from './client.js';
import { POGL } from './flag.js';

const FLUSH_MS = 15_000;
const FLUSH_SIZE = 20;
const MAX_QUEUE = 200;
/** 한 번 실행하는 동안 보낼 오류 수 (같은 오류가 계속 나도 넘치지 않게) */
const MAX_ERRORS = 10;

let queue = [];
let timer = null;
let ready = false;
const errorsSeen = new Set();

function clean(data) {
  if (!data || typeof data !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    out[k] = typeof v === 'string' ? v.slice(0, 300) : v;
  }
  return out;
}

/** 기록 하나 남기기. name: 영문 소문자_밑줄 */
export function track(name, data) {
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push({ n: name, t: Date.now(), x: clean(data) });
  if (!ready) return;
  if (queue.length >= FLUSH_SIZE) flush();
  else if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

/** 모인 기록을 보낸다. 화면을 닫을 때는 sendBeacon(닫혀도 전송됨)으로. */
export function flush(closing = false) {
  clearTimeout(timer);
  timer = null;
  const base = apiBase();
  if (!queue.length || !base || !ready) return;
  const batch = queue.splice(0, 50);
  // text/plain이면 CORS 사전 요청 없이 바로 간다.
  const body = JSON.stringify({ c: clientTag(), e: batch });
  const url = `${base}/api/log`;
  let sent = false;
  if (closing && navigator.sendBeacon) {
    try {
      sent = navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }));
    } catch {
      sent = false;
    }
  }
  if (!sent) {
    fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, keepalive: true }).catch(() => {
      // 못 보내면 버린다 (게임에는 영향 없음)
    });
  }
  if (queue.length) timer = setTimeout(flush, 1000);
}

/* ------------------------------------------------ 오류 */

function reportError(kind, message, where, stack) {
  const msg = String(message ?? '').slice(0, 200);
  // 다른 사이트 스크립트(광고 등) 오류는 내용이 없어서 남기지 않는다.
  if (!msg || msg === 'Script error.' || errorsSeen.size >= MAX_ERRORS) return;
  const key = `${kind}:${msg}:${where ?? ''}`;
  if (errorsSeen.has(key)) return;
  errorsSeen.add(key);
  track('client_error', { kind, msg, where: where ?? null, stack: stack ? String(stack).slice(0, 600) : null, screen: currentScreen });
}

window.addEventListener('error', (ev) => {
  const file = ev.filename ? ev.filename.replace(/^.*\//, '') : '';
  reportError('error', ev.message, file ? `${file}:${ev.lineno}:${ev.colno}` : null, ev.error?.stack);
});
window.addEventListener('unhandledrejection', (ev) => {
  const r = ev.reason;
  reportError('promise', r?.message ?? r, null, r?.stack);
});

/** 직접 잡은 오류도 남길 때 (예: 서버 요청 실패) */
export function trackError(kind, err, extra) {
  reportError(kind, err?.message ?? err, extra ?? null, err?.stack);
}

/* ------------------------------------------------ 화면 */

let currentScreen = null;
let screenSince = Date.now();

/** 화면이 바뀔 때. 앞 화면에 머문 시간도 같이 남긴다. */
export function trackScreen(screen) {
  if (screen === currentScreen) return;
  const now = Date.now();
  track('screen', { s: screen, from: currentScreen, stayMs: currentScreen ? now - screenSince : null });
  currentScreen = screen;
  screenSince = now;
}

/* ------------------------------------------------ 시작·종료 */

function entryInfo() {
  const q = new URLSearchParams(location.search);
  let ref = null;
  try {
    ref = document.referrer ? new URL(document.referrer).hostname : null;
    if (ref === location.hostname) ref = null;
  } catch {
    ref = null;
  }
  return {
    invite: !POGL && q.has('room'), // 포글의 room은 포글 방 번호
    ref,
    utm: q.get('utm_source') ?? null,
    standalone: matchMedia?.('(display-mode: standalone)').matches || undefined,
  };
}

track('app_open', entryInfo());

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (currentScreen) track('app_hide', { s: currentScreen, stayMs: Date.now() - screenSince });
    flush(true);
  } else if (ready) {
    screenSince = Date.now();
    track('app_resume', { s: currentScreen });
  }
});
window.addEventListener('pagehide', () => flush(true));

// 앱 버전을 읽은 뒤부터 보낸다 (앞서 모인 기록에도 버전이 붙게).
versionReady.then(() => {
  ready = true;
  if (queue.length) timer = setTimeout(flush, 2000);
});
