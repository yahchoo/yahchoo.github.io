// 포글(pogl.com) 빌드에서만 쓰는 것: 자동 계정, 2배 패스, 방 코드 복사, 화면 손질.
// 웹·앱에서는 불러오기만 하고 아무것도 하지 않는다 (flag.js의 POGL이 false).
//
// window.pogl은 포글이 페이지에 넣어 준다. 없거나 실패해도 게임은 그대로 할 수 있어야 한다.
import { POGL } from './flag.js';
import { authToken, clearSession, currentUser, doublePoints, poglLogin, refreshMe, savePass, setReauth } from './account.js';
import { DOUBLE_DAILY_LIMIT, POGL_FREE_DOUBLE } from './points.js';
import { track } from './track.js';

const KEY = 'yacht.pogl.key'; // 포글에 저장할 수 없을 때만 쓰는 계정 열쇠
const OWNER = 'yacht.pogl.owner'; // 지금 로그인이 어느 열쇠의 것인지 (앞 16글자)
const PASS_SKU = 'double_pass';
const POCO_ICON = 'https://pogl.com/brand/poco.svg';
/** 첫 게임을 시작할 때 계정을 기다리는 최대 시간 */
const ACCOUNT_WAIT_MS = 1500;
const LOAD_TIMEOUT_MS = 10_000;
/** 같이 하기는 점수 포인트가 조금 늦게 들어온다 */
const MATCH_DELAY_MS = 1500;

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readLocal(name) {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

function writeLocal(name, value) {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch {
    // 저장소를 못 쓰면 이번 실행 동안만
  }
}

/* ---------------------------------------------------------------- 자동 계정 */

const isKey = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** 포글 저장을 읽는 데 성공했을 때만 true. 실패했으면 이번 실행 동안 절대 save하지 않는다. */
let canSave = false;
let keyPromise = null;

/** 저장된 계정 열쇠 (없으면 null) */
function storedKey() {
  keyPromise ??= (async () => {
    try {
      const data = await Promise.race([
        window.pogl.load(),
        sleep(LOAD_TIMEOUT_MS).then(() => {
          throw new Error('load timeout');
        }),
      ]);
      canSave = true;
      return isKey(data?.key) ? data.key : null;
    } catch {
      // 셸 밖(window.pogl 없음)이거나 읽기 실패
      const key = readLocal(KEY);
      return isKey(key) ? key : null;
    }
  })();
  return keyPromise;
}

async function createKey() {
  const key = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  keyPromise = Promise.resolve(key);
  if (!canSave) writeLocal(KEY, key);
  else {
    try {
      await window.pogl.save({ version: 1, key });
    } catch (err) {
      console.warn('pogl save 실패', err);
    }
  }
  return key;
}

async function login(key) {
  await poglLogin(key);
  writeLocal(OWNER, key.slice(0, 16));
}

let resumed = null;
let creating = null;

/** 앱을 열 때: 저장된 열쇠가 있으면 조용히 이어 준다. 계정을 새로 만들지는 않는다. */
export function resumeAccount() {
  resumed ??= (async () => {
    const key = await storedKey();
    // 같은 기기의 다른 사람(또는 지운 계정)의 로그인이 남아 있으면 버린다
    if (authToken() && readLocal(OWNER) !== key?.slice(0, 16)) clearSession();
    if (key) {
      await login(key);
      loadShop(); // 이미 패스를 산 사람은 게임을 끝내기 전에 별이 나오게 (기다리지 않는다)
    }
  })().catch((err) => console.warn('pogl 로그인 실패', err));
  return resumed;
}

/** 계정이 없으면 만든다. 성공하면 true. 실패해도 예외를 던지지 않는다. */
export function ensureAccount() {
  creating ??= (async () => {
    await resumeAccount();
    if (currentUser()) return true;
    await login((await storedKey()) ?? (await createKey()));
    loadShop(); // 방금 이어진 계정에도 보유 여부를 맞춘다
    return true;
  })()
    .catch((err) => {
      console.warn('pogl 계정을 만들지 못함', err);
      return false;
    })
    .finally(() => {
      creating = null;
    });
  return creating;
}

/** 게임 시작을 오래 붙잡지 않고 계정을 기다린다. */
export function waitAccount() {
  return Promise.race([ensureAccount(), sleep(ACCOUNT_WAIT_MS)]);
}

/** 계정 삭제 뒤: 열쇠도 지운다. */
export async function forgetAccount() {
  keyPromise = Promise.resolve(null);
  resumed = Promise.resolve();
  writeLocal(KEY, null);
  writeLocal(OWNER, null);
  if (!canSave) return;
  try {
    await window.pogl.save(null);
  } catch (err) {
    console.warn('pogl save 실패', err);
  }
}

/* ---------------------------------------------------------------- 2배 패스 */

const pass = { product: null, owned: false };
/** 구매에 성공한 횟수. 조회 중에 산 경우 예전 조회 결과를 버린다. */
let bought = 0;

let testPromise = null;

/** 만든 사람이거나 미리보기라 구매가 0포코 테스트인지. 알 수 없으면 undefined (리포트에서 테스트를 빼는 데만 쓴다) */
function isTester() {
  testPromise ??= (async () => {
    if (window.pogl.env === 'preview') return true;
    const who = await Promise.race([window.pogl.me(), sleep(3000)]);
    return who ? !!who.creator : undefined;
  })().catch(() => undefined);
  return testPromise;
}

/** 2배 패스 기록. test: 테스트면 true, 이용자면 false, 모르면 null */
async function trackPass(name, data) {
  track(name, { ...data, test: (await isTester()) ?? null });
}

/** 서버의 값(이름 옆 별)이 다르면 맞춘다. 실패해도 게임에는 영향이 없다. */
async function syncPass(owned) {
  const test = await isTester();
  const me = currentUser();
  if (!me || (!!me.pass === owned && (test === undefined || !!me.passTest === test))) return;
  savePass(owned, test).catch((err) => console.warn('패스 표시를 맞추지 못함', err));
}

/** 패스를 팔고 있는지, 가지고 있는지. 셸 밖이거나 실패하면 구매 UI를 숨긴다. */
export async function loadShop() {
  const pogl = window.pogl;
  if (!pogl?.inShell) return;
  const before = bought;
  try {
    const { products = [], inventory } = await pogl.shop.list();
    pass.product = products.find((p) => p.sku === PASS_SKU && Number.isFinite(p.priceCoins)) ?? null;
    // 보유 목록이 없으면 '없음'이 아니라 모르는 것: 아무것도 바꾸지 않는다
    if (!Array.isArray(inventory) || before !== bought) return;
    pass.owned = inventory.some((i) => i.sku === PASS_SKU && i.qty !== 0);
    syncPass(pass.owned);
  } catch (err) {
    pass.product = null;
    console.warn('pogl shop 실패', err);
  }
}

/**
 * 결제 확인 창은 포글이 띄운다. 샀으면 true.
 * 취소와 결제 실패를 확실히 가를 수 없어서(취소도 오류로 온다) 구별하지 않고, 받은 오류 이름만 기록한다.
 */
async function buyPass() {
  let ok = false;
  let error;
  try {
    const r = await window.pogl.shop.buy(PASS_SKU);
    ok = !!r?.ok;
    if (!ok && r?.error) error = String(r.error).slice(0, 60);
  } catch (err) {
    error = String(err?.message ?? err).slice(0, 60);
  }
  if (ok) {
    pass.owned = true;
    bought += 1;
    syncPass(true);
  }
  trackPass('pass_buy', { ok, error });
  return ok;
}

function priceTag() {
  const box = el('span', 'poco');
  const icon = el('img');
  icon.src = POCO_ICON;
  icon.alt = '포코';
  icon.width = icon.height = 18;
  box.append(icon, el('b', '', pass.product.priceCoins.toLocaleString()));
  return box;
}

function buyButton(cls, { where, toast, after }) {
  const b = el('button', cls);
  b.type = 'button';
  const head = el('span', 'pass-head');
  head.append(el('span', '', pass.product.name), priceTag());
  b.append(head, el('small', '', '한 번 사면 계속 · 하루 5번까지 자동 2배'));
  b.addEventListener('click', async () => {
    b.disabled = true;
    const ok = await buyPass();
    b.disabled = false;
    if (ok) after();
    else toast('구매하지 않았어요');
  });
  trackPass('pass_offer', { where });
  return b;
}

/** 결과창의 2배 상태: `${kind}:${ref}` → { ready, busy, done, limit, failed, offer } */
const games = new Map();

/**
 * 결과창의 2배 자리. base: 이 판의 점수 포인트.
 * hooks: { toast, applied(kind, 서버 응답), repaint() }
 */
export function renderPoglDouble(box, kind, ref, base, hooks) {
  if (!currentUser() || !ref || !(base > 0)) return;
  const key = `${kind}:${ref}`;
  let st = games.get(key);
  if (!st) {
    games.set(key, (st = {}));
    Promise.all([loadShop(), refreshMe(), kind === 'match' ? sleep(MATCH_DELAY_MS) : null]).then(() => {
      st.ready = true;
      hooks.repaint();
    });
  }
  const row = el('div', 'double-offer');
  box.append(row);
  if (!st.ready) return;

  const used = currentUser().double?.used ?? 0;
  const note = (text) => row.append(el('small', 'double-note', text));
  const chip = (text, cls = 'double-done') => row.append(el('span', `points-chip ${cls}`, text));

  const apply = async (withPass) => {
    st.busy = true;
    st.failed = false;
    try {
      const r = await doublePoints(kind, ref, withPass);
      st.done = { points: r.points, withPass, used: r.double?.used ?? used + 1 };
      trackPass(withPass ? 'double_pass' : 'double_free', { kind });
      hooks.applied(kind, r);
    } catch (err) {
      if (/이미 2배/.test(err.message ?? '')) st.done = { points: base, withPass, used };
      else if (/다 받았어요/.test(err.message ?? '')) {
        st.limit = true;
        await refreshMe();
      } else {
        st.failed = true;
        hooks.toast(err.message ?? '잠시 후 다시 시도해 주세요');
      }
    }
    st.busy = false;
    hooks.repaint();
  };

  const limitText = () => {
    chip(`오늘 2배 ${DOUBLE_DAILY_LIMIT}번을 다 받았어요`, 'double-used');
    note('자정(한국 시간)에 다시 채워져요');
  };

  if (st.done) {
    const { points, withPass } = st.done;
    chip(
      withPass
        ? `2배 패스로 +${points.toLocaleString()}P 더 받았어요 · 오늘 ${st.done.used}/${DOUBLE_DAILY_LIMIT}번`
        : `+${points.toLocaleString()}P 더 받았어요 (2배)`,
    );
  } else if (st.busy) {
    note('2배 받는 중…');
  } else if (used >= DOUBLE_DAILY_LIMIT) {
    limitText();
  } else if (pass.owned && !st.failed) {
    note('2배 받는 중…');
    apply(true);
  } else if (pass.owned || used < POGL_FREE_DOUBLE) {
    const b = el('button', 'btn btn-reward wide', pass.owned ? '2배 다시 받기' : `2배 받기 · 오늘 무료 ${POGL_FREE_DOUBLE}번`);
    b.type = 'button';
    b.addEventListener('click', () => {
      b.disabled = true;
      apply(pass.owned);
    });
    row.append(b);
    note(`+${base.toLocaleString()}P · 점수 포인트 2배 · 승리·참가 보너스는 제외`);
  } else if (pass.product) {
    const offered = st.offer;
    st.offer ??= buyButton('btn btn-reward btn-pass wide', { where: 'result', toast: hooks.toast, after: hooks.repaint });
    row.append(offered ?? st.offer);
  } else {
    note('오늘 무료 2배는 받았어요 · 자정(한국 시간)에 다시 채워져요');
  }
}

let closetOffer = null;

let closetUsing = null;

/** 내 아바타 화면: 패스가 없으면 작은 안내 한 줄, 있으면 사용 중 표시 */
export function renderPassLine(toast, after) {
  const help = document.querySelector('.closet-help');
  // 상점 조회가 실패했으면 서버에 남은 값을 따른다
  if (pass.owned || (!pass.product && currentUser()?.pass)) {
    closetOffer?.remove();
    if (!closetUsing) {
      closetUsing = el('p', 'pass-using');
      closetUsing.append(passStar(), el('span', '', '2배 패스 사용 중'));
    }
    if (!closetUsing.isConnected) help.after(closetUsing);
    return;
  }
  closetUsing?.remove();
  if (!pass.product) {
    closetOffer?.remove();
    return;
  }
  closetOffer ??= buyButton('pass-line', { where: 'closet', toast, after });
  if (!closetOffer.isConnected) help.after(closetOffer);
}

/* ---------------------------------------------------------------- 패스 별 */

const STAR_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2.2l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="#ffc41f" stroke="#5a3b00" stroke-width="1.9" stroke-linejoin="round"/></svg>';

/** 2배 패스를 가진 사람 표시: 금색 별 (SVG로 그린다) */
export function passStar() {
  const star = el('span', 'pass-star');
  star.setAttribute('role', 'img');
  star.setAttribute('aria-label', '2배 패스');
  star.title = '2배 패스';
  star.innerHTML = STAR_SVG;
  return star;
}

/**
 * 이름만 든 요소에 별을 붙인다. 이름은 줄임표가 되어도 별은 남는다.
 * 포글이 아니거나 패스가 없으면 요소를 그대로 돌려준다 (웹·앱의 화면은 바뀌지 않는다).
 */
export function markPass(node, has) {
  if (!POGL || !has) return node;
  const name = el('span', 'pass-text', node.textContent);
  node.replaceChildren(name, passStar());
  node.classList.add('has-pass');
  return node;
}

/* ---------------------------------------------------------------- 방 코드 복사 */

/** 포글 iframe에서는 navigator.clipboard가 막혀 있어 예전 방식만 쓴다. 성공했을 때만 true. */
export function copyCode(code) {
  const area = el('textarea');
  area.value = code;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

/* ---------------------------------------------------------------- 화면 손질 */

/** 시작 버튼 표시: 지금 눌러야 하는 버튼 하나에만 data-pogl-card="start" */
function markStart() {
  const home = document.querySelector('#home [data-go="solo"]');
  const basic = document.querySelector('.solo-opt[data-solo-items="0"]');
  let target = null;
  if (!$('solo-pick').hidden) target = basic;
  else if (!$('home').hidden && !document.querySelector('.overlay:not([hidden])')) target = home;
  for (const b of [home, basic]) {
    if (b === target) b.dataset.poglCard = 'start';
    else delete b.dataset.poglCard;
  }
}

export function initPogl() {
  if (!POGL) return;
  document.documentElement.classList.add('pogl');
  setReauth(async () => {
    const key = await storedKey();
    if (!key) return false;
    await login(key);
    return true;
  });

  const observer = new MutationObserver(markStart);
  for (const node of [$('home'), ...document.querySelectorAll('.overlay')]) {
    observer.observe(node, { attributes: true, attributeFilter: ['hidden'] });
  }
  markStart();

  // 로그인 안내 문구
  for (const p of document.querySelectorAll('#rules p')) p.textContent = p.textContent.replace('로그인하면 ', '');

  // 초대 대신 코드 복사
  $('invite-label').textContent = '코드 복사';
  $('copy-invite').querySelector('svg').innerHTML = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';

  // 눈 내리기 설정 (기본 끔)
  const winterRow = $('set-winter').closest('.set-row');
  winterRow.querySelector('small').textContent = '눈 쌓인 화면. 12월~2월에는 저절로 켜져요';
  const snow = winterRow.cloneNode(true);
  snow.querySelector('b').textContent = '눈 내리기';
  snow.querySelector('small').textContent = '화면에 눈이 내리고 쌓인 눈이 움직여요';
  snow.querySelector('input').id = 'set-snow';
  winterRow.after(snow);

  keepFormsInFrame();
}

/**
 * 포글의 iframe sandbox에 allow-forms가 없으면 <form> 전송이 submit 이벤트 전에 막히고
 * 콘솔 오류가 난다. 브라우저의 전송은 막고 같은 submit 이벤트를 직접 보낸다.
 */
function keepFormsInFrame() {
  const send = (form, ev) => {
    ev.preventDefault();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
  };
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest?.('button[type="submit"]');
    if (button?.form && !button.disabled) send(button.form, ev);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing || !(ev.target instanceof HTMLInputElement) || !ev.target.form) return;
    if (ev.target.form.querySelector('button[type="submit"]:disabled')) return;
    send(ev.target.form, ev);
  });
}
