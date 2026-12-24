import { clientTag } from './client.js';
import { DOUBLE_DAILY_LIMIT } from './points.js';
// 계정: 로그인 토큰 보관, 서버 요청, 구글 로그인 버튼, 내 정보(포인트·아바타) 상태.

import { GOOGLE_CLIENT_ID } from './config.js';
import { apiBase } from './net.js';
import { POGL } from './flag.js';

const TOKEN_KEY = 'yacht.token';
const ME_KEY = 'yacht.me'; // 화면을 빨리 그리기 위한 마지막 내 정보 (서버가 기준)

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 저장소를 못 쓰는 환경에서는 이번 방문 동안만 로그인 유지
  }
}

let token = typeof read(TOKEN_KEY) === 'string' ? read(TOKEN_KEY) : null;
let me = token ? read(ME_KEY) : null;
const listeners = new Set();

export function authToken() {
  return token;
}

/** 내 정보: { nickname, nicknameSet, points, avatar, owned } 또는 null(로그인 안 함) */
export function currentUser() {
  return me;
}

export function onAccountChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setMe(next) {
  me = next;
  write(ME_KEY, next);
  for (const fn of listeners) fn(me);
}

function setSession(nextToken, nextMe) {
  token = nextToken;
  write(TOKEN_KEY, nextToken);
  setMe(nextMe);
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** 서버 요청을 이만큼 기다려도 답이 없으면 끊는다. */
const API_TIMEOUT_MS = 8000;

/** 로그인이 만료됐을 때 조용히 다시 로그인하는 함수 (포글 자동 계정). 성공하면 true. */
let reauth = null;
export function setReauth(fn) {
  reauth = fn;
}

/** 서버 요청. 로그인했으면 토큰을 붙인다. body가 있으면 POST. */
export async function api(path, body, retried = false) {
  const base = apiBase();
  if (!base) throw new ApiError('서버가 연결되지 않았어요', 0);
  const headers = { 'X-Client': clientTag() };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // 휴대폰에서 연결이 끊기거나(앱이 뒤로 갔다 오면 낡은 연결이 남기도 함) 응답이 오지 않으면 끝없이 기다리지 않는다.
  // 기다리던 굴리기 등은 오류로 끝나고, 혼자 하기는 서버 상태로 다시 맞춘다.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  let res;
  let data;
  try {
    res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    data = await res.json().catch(() => ({}));
  } catch {
    throw new ApiError(
      ctrl.signal.aborted ? '서버 응답이 늦어요. 다시 시도해 주세요' : '서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요',
      0,
    );
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 && token) {
    // 로그인이 만료됨
    if (reauth && !retried) {
      token = null;
      if (await reauth().catch(() => false)) return api(path, body, true);
    }
    setSession(null, null);
  }
  if (!res.ok) throw new ApiError(data.error ?? '잠시 후 다시 시도해 주세요', res.status);
  return data;
}

/** 로그인 기능을 쓸 수 있는지. (구글 클라이언트 ID가 있거나, 로컬 개발) */
export function loginAvailable() {
  if (POGL) return false; // 포글은 로그인 화면 없이 자동 계정을 쓴다
  return !!apiBase() && (!!GOOGLE_CLIENT_ID || isLocalDev() || appleLoginAvailable() || googleNativeAvailable());
}

/* ---------------------------------------------------------------- 포글 자동 계정 (pogl.js) */

export async function poglLogin(key) {
  const data = await api('/api/auth/pogl', { key });
  setSession(data.token, data.me);
  return data.me;
}

/** 이 기기에 남은 로그인만 지운다 (서버 요청 없음) */
export function clearSession() {
  setSession(null, null);
}

/* ---------------------------------------------------------------- 구글 로그인 (앱 전용, 네이티브) */
// 앱 안 화면(WebView)에서는 구글이 웹 로그인을 막아서, 앱에서는 구글 로그인 SDK로 받은 ID 토큰을 서버로 보낸다.

function googleNative() {
  const app = globalThis.YachooNative;
  if (!app?.isNative || !app.SocialLogin || !app.auth?.googleWeb) return null;
  if (app.platform === 'ios') return app.auth.googleIos ? app : null;
  return app.platform === 'android' ? app : null;
}

export function googleNativeAvailable() {
  return !!googleNative() && !!apiBase();
}

let googleReady = null;

/** 앱 구글 로그인. 사용자가 취소하면 null. */
export async function googleNativeLogin() {
  const app = googleNative();
  if (!app) throw new Error('구글 로그인을 쓸 수 없어요');
  // 안드로이드는 웹 클라이언트 ID로 토큰을 받는다 (토큰 aud가 웹 ID라 서버 설정 그대로 통과)
  const google = app.platform === 'ios'
    ? { iOSClientId: app.auth.googleIos, iOSServerClientId: app.auth.googleWeb, mode: 'online' }
    : { webClientId: app.auth.googleWeb, mode: 'online' };
  googleReady ??= app.SocialLogin.initialize({ google }).catch((err) => {
    googleReady = null;
    throw err;
  });
  await googleReady;
  let res;
  try {
    res = await app.SocialLogin.login({ provider: 'google', options: { scopes: [] } });
  } catch (err) {
    if (/cancel/i.test(String(err?.message ?? err?.code ?? ''))) return null;
    throw new Error('구글 로그인에 실패했어요. 잠시 후 다시 시도해 주세요');
  }
  const idToken = res?.result?.idToken;
  if (!idToken) throw new Error('구글 로그인 정보를 받지 못했어요');
  const data = await api('/api/auth/google', { credential: idToken });
  setSession(data.token, data.me);
  return data.me;
}

/* ---------------------------------------------------------------- Apple로 로그인 (iOS 앱 전용) */

/** iOS 앱에 넣은 앱 번들 ID. 서버(wrangler.toml의 APPLE_CLIENT_IDS)와 같아야 한다. */
const APPLE_CLIENT_ID = 'com.ohsang.play.yahchoo';

/** Capacitor iOS 앱이고 Apple 로그인 플러그인(@capacitor-community/apple-sign-in)이 있을 때만. 웹에서는 없음. */
function applePlugin() {
  const app = globalThis.YachooNative;
  if (app?.isNative && app.platform === 'ios' && app.SignInWithApple) return app.SignInWithApple;
  const cap = globalThis.Capacitor;
  if (!cap?.isNativePlatform?.() || cap.getPlatform?.() !== 'ios') return null;
  return cap.Plugins?.SignInWithApple ?? null;
}

export function appleLoginAvailable() {
  return !!applePlugin() && !!apiBase();
}

function randomHex(n) {
  return [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Apple로 로그인. 사용자가 취소하면 null. 성공하면 내 정보. */
export async function appleLogin() {
  const plugin = applePlugin();
  if (!plugin) throw new Error('Apple 로그인은 iPhone 앱에서만 쓸 수 있어요');
  const nonce = randomHex(16);
  let response;
  try {
    ({ response } = await plugin.authorize({
      clientId: APPLE_CLIENT_ID,
      redirectURI: 'https://yahchoo.ohsangplay.com',
      scopes: '', // 이름·이메일은 받지 않는다
      state: randomHex(8),
      nonce,
    }));
  } catch (err) {
    // 사용자가 창을 닫음 (ASAuthorizationError.canceled = 1001)
    if (String(err?.code ?? err?.message ?? '').includes('1001') || /cancel/i.test(String(err?.message ?? ''))) return null;
    throw new Error('Apple 로그인에 실패했어요. 잠시 후 다시 시도해 주세요');
  }
  if (!response?.identityToken) throw new Error('Apple 로그인 정보를 받지 못했어요');
  const data = await api('/api/auth/apple', {
    identityToken: response.identityToken,
    authorizationCode: response.authorizationCode ?? null,
    nonce,
  });
  setSession(data.token, data.me);
  return data.me;
}

/** 앱에서 보상형 광고를 본 뒤: 그 판의 점수 포인트를 한 번 더 받는다. → { points, balance } */
export async function doublePoints(kind, ref, pass = undefined) {
  try {
    const data = await api('/api/points/double', { kind, ref, pass });
    if (me && data.double) setMe({ ...me, points: data.balance, double: data.double });
    else updatePoints(data.balance);
    return data;
  } catch (err) {
    // 오늘 횟수를 다 썼으면 남은 횟수를 0으로 맞춘다
    if (!POGL && me && /다 받았어요/.test(err?.message ?? '')) setMe({ ...me, double: { ...(me.double ?? { limit: DOUBLE_DAILY_LIMIT }), left: 0 } });
    throw err;
  }
}

/** 포글: 2배 패스 보유 여부를 서버에 맞춘다 (이름 옆 별 표시용). 바뀌면 화면도 다시 그려진다. */
export async function savePass(owned, test) {
  await api('/api/me/pass', { owned, test });
  if (me) setMe({ ...me, pass: owned, passTest: test ?? me.passTest });
}

/**
 * 출석: 오늘 한 판을 끝낸 뒤 부른다. → { granted, streak, points, bonus, balance, need? }
 * 오늘 이미 받았거나 아직 판을 안 끝냈으면 granted: false.
 */
export async function attend() {
  const data = await api('/api/attend', {});
  if (me) setMe({ ...me, points: data.balance ?? me.points, attend: { ...(me.attend ?? {}), today: !!data.today, streak: data.streak } });
  return data;
}

/** 출석 상태 { today, streak, points, weekBonus } (모르면 null) */
export function attendStatus() {
  return me?.attend ?? null;
}

/** 오늘 남은 '광고 보고 2배' 횟수 { left, limit } (모르면 null) */
export function doubleStatus() {
  return me?.double ?? null;
}

/** 계정 삭제: 포인트·아이템·랭킹·기록을 모두 지우고 이 기기에서도 로그아웃한다. Apple 계정은 연결도 해제된다. */
export async function deleteAccount() {
  await api('/api/me/delete', {});
  setSession(null, null);
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    // 무시
  }
}

/** 내 컴퓨터의 테스트 서버(http://localhost)에서만 true. 앱(capacitor://localhost, https://localhost)은 아니다. */
export function isLocalDev() {
  if (globalThis.YachooNative?.isNative) return false;
  return location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname);
}

/** 서버에서 내 정보를 다시 받아 온다. */
export async function refreshMe() {
  if (!token) return null;
  try {
    const { me: fresh } = await api('/api/me');
    setMe(fresh);
  } catch {
    // 오프라인이면 마지막 정보를 그대로 쓴다
  }
  return me;
}

/** 포인트만 바뀌었을 때 (서버가 새 잔액을 알려 줌) */
export function updatePoints(balance) {
  if (me && typeof balance === 'number') setMe({ ...me, points: balance });
}

export async function logout() {
  try {
    if (token) await api('/api/auth/logout', {});
  } catch {
    // 서버에 닿지 않아도 이 기기에서는 로그아웃
  }
  setSession(null, null);
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    // 무시
  }
}

export async function saveProfile(changes) {
  const { me: fresh } = await api('/api/me/profile', changes);
  setMe(fresh);
  return fresh;
}

export async function buyItem(itemId) {
  const { me: fresh } = await api('/api/shop/buy', { itemId });
  setMe(fresh);
  return fresh;
}

/* ---------------------------------------------------------------- 구글 로그인 버튼 */

let gisPromise = null;

function loadGis() {
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve(window.google);
    s.onerror = () => {
      gisPromise = null;
      reject(new Error('구글 로그인을 불러오지 못했어요. 잠시 후 다시 시도해 주세요'));
    };
    document.head.append(s);
  });
  return gisPromise;
}

/**
 * [container] 안에 구글 로그인 버튼을 그린다. 로그인에 성공하면 onDone(me), 실패하면 onError(message).
 */
export async function mountGoogleButton(container, { onDone, onError }) {
  container.replaceChildren();
  if (!GOOGLE_CLIENT_ID) return;
  try {
    const google = await loadGis();
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: async ({ credential }) => {
        try {
          const data = await api('/api/auth/google', { credential });
          setSession(data.token, data.me);
          onDone(data.me);
        } catch (err) {
          onError(err.message);
        }
      },
      ux_mode: 'popup',
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    google.accounts.id.renderButton(container, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
      logo_alignment: 'left',
      locale: 'ko',
      width: Math.min(320, container.clientWidth || 300),
    });
  } catch (err) {
    onError(err.message);
  }
}

/** 로컬 개발용 로그인 (서버에 DEV_LOGIN=1이 있을 때만 동작) */
export async function devLogin(name) {
  const data = await api('/api/auth/dev', { sub: name });
  setSession(data.token, data.me);
  return data.me;
}
