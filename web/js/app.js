// 사용 기록·오류 수집을 가장 먼저 켠다 (다른 모듈에서 나는 오류도 잡히게).
import { track, trackScreen } from './track.js';
import {
  CATEGORIES,
  CATEGORY_INFO,
  ROLLS_PER_TURN,
  UPPER,
  UPPER_BONUS,
  UPPER_BONUS_THRESHOLD,
  bonusFor,
  filledCount,
  scoreFor,
  totalFor,
  upperSubtotal,
} from './rules.js';
import { makeDie, paintDie } from './dice.js';
import { bestScore, claimSolo, clearSoloSaves, fetchRankings, hasSoloInProgress, myRankingIds, openSolo, savedInitials, submitRanking } from './solo.js';
import { RoomConnection, activeRoom, apiBase, createRoom } from './net.js';
import { ITEMS, ITEM_BY_ID, SLOTS, renderAvatar } from './avatar.js';
import {
  appleLogin, appleLoginAvailable, authToken, googleNativeAvailable, googleNativeLogin, buyItem, currentUser, deleteAccount, devLogin, doublePoints, doubleStatus, isLocalDev, loginAvailable, logout, mountGoogleButton,
  onAccountChange, refreshMe, saveProfile, updatePoints, attend, attendStatus,
} from './account.js';
import { getVolume, setSound, setTapSound, setVolume, sfx, soundOn, tap, tapSoundOn } from './sfx.js';
import { CATEGORY_MAX, loadStats, recordMatch, recordSolo } from './stats.js';
import { onScreen as winterScreen, setSnowMotion, setWinter, snowMotionOn, winterOn } from './winter.js';
import { POGL } from './flag.js';
import {
  copyCode, ensureAccount, forgetAccount, initPogl, loadShop, markPass, renderPassLine, renderPoglDouble, resumeAccount, waitAccount,
} from './pogl.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { DOUBLE_DAILY_LIMIT, JEERS, itemBuyCost, NICKNAME_CHANGE_COST, scorePoints } from './points.js';
import { fillAds, prepareRewarded, rewardedAvailable, startNativeAds, watchRewarded } from './ads.js';
import { haptic, hapticOn, inApp, native, setHaptic, share } from './native.js';
import { offerApp } from './openapp.js';
import { GAME_ITEM, GAME_ITEMS, itemIcon } from './gameitems.js';

const $ = (id) => document.getElementById(id);
const MODE_LABEL = { '1v1': '1:1', '1v1v1': '1:1:1', '2v2': '2:2' };
const TEAM_NAME = ['빨강 팀', '파랑 팀'];
const NICK_KEY = 'yacht.nick';

/* ---------------------------------------------------------------- 공통 */

function show(screen) {
  for (const id of ['home', 'online', 'lobby', 'game', 'ranking', 'closet', 'stats']) $(id).hidden = id !== screen;
  $('flash').hidden = true;
  window.scrollTo(0, 0);
  requestAnimationFrame(() => fillAds(screen));
  winterScreen(screen);
  let name = screen;
  try {
    if (screen === 'game') name = ui.kind === 'online' ? 'game_online' : 'game_solo';
  } catch {
    // 처음 불러오는 중
  }
  trackScreen(name);
}

function openOverlay(id) {
  $(id).hidden = false;
  $(id).querySelector('button')?.focus();
}

function closeOverlay(id) {
  $(id).hidden = true;
}

/* 결과창은 바깥을 눌러도 닫지 않는다. 대신 버튼(한 판 더, 점수판 보기 등)을 반짝여서 어디를 누르면 되는지 알려 준다. */
let nudgeTimer = null;
function nudgeResult() {
  const actions = $('result-actions');
  const hint = $('result-hint');
  actions.classList.remove('nudge');
  void actions.offsetWidth; // 애니메이션 다시 시작
  actions.classList.add('nudge');
  hint.textContent = '아래 버튼을 눌러 주세요';
  hint.classList.add('show');
  haptic('light', 20);
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => {
    actions.classList.remove('nudge');
    hint.classList.remove('show');
  }, 1600);
}

for (const overlay of document.querySelectorAll('.overlay')) {
  overlay.addEventListener('click', (ev) => {
    if (overlay.id === 'result' && !ev.target.closest('.result-actions, button, a, input')) {
      nudgeResult();
      return;
    }
    if (ev.target === overlay && overlay.id !== 'result' && overlay.id !== 'att' && overlay.id !== 'attack-show') closeOverlay(overlay.id);
    if (ev.target.closest('[data-close]')) closeOverlay(overlay.id);
  });
}
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  for (const id of ['rules', 'confirm', 'login', 'settings']) if (!$(id).hidden) closeOverlay(id);
});

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pennant(cls) {
  return el('i', `pen ${cls}`);
}

let toastTimer = null;
function toast(text) {
  // 게임 화면에서는 트레이 아래, 다른 화면에서는 화면 위쪽에 띄운다.
  // 포글은 결과창에서 구매 실패 같은 알림이 나오므로, 결과창이 열려 있으면 그 위에 띄운다.
  const inGame = !$('game').hidden && !(POGL && !$('result').hidden);
  const box = inGame ? $('toast') : $('flash');
  $('toast').textContent = '';
  $('flash').hidden = true;
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.textContent = '';
    if (!inGame) box.hidden = true;
  }, 3500);
}

let confirmAction = null;
function confirmExit(text, action, okText = '나가기', { cancelText = '계속하기', danger = true } = {}) {
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okText;
  $('confirm-ok').className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  $('confirm').querySelector('[data-close]').textContent = cancelText;
  confirmAction = action;
  openOverlay('confirm');
}
$('confirm-ok').addEventListener('click', () => {
  closeOverlay('confirm');
  confirmAction?.();
});

function nickname() {
  try {
    return localStorage.getItem(NICK_KEY) ?? '';
  } catch {
    return '';
  }
}

function setUrlRoom(code) {
  if (POGL) return; // 포글 주소의 room은 포글 방 번호이고, replaceState는 오류가 된다
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  history.replaceState(null, '', url);
}

/* ---------------------------------------------------------------- 규칙 표 */

(() => {
  const table = $('rules-table');
  for (const cat of CATEGORIES) {
    const tr = el('tr');
    tr.append(el('th', '', CATEGORY_INFO[cat].name), el('td', '', CATEGORY_INFO[cat].hint));
    table.append(tr);
  }
  const list = $('item-rules');
  for (const it of GAME_ITEMS) {
    const li = el('li', it.attack ? 'atk' : '');
    li.append(itemIcon(it.id), el('b', '', it.full), el('span', '', it.desc));
    list.append(li);
  }
  for (const box of document.querySelectorAll('[data-item-icons]')) {
    // 혼자 하기에는 공격 아이템이 없다
    const solo = box.dataset.itemIcons === 'solo';
    for (const it of GAME_ITEMS) if (!(solo && it.attack)) box.append(itemIcon(it.id, `item-ic${it.attack ? ' atk' : ''}`));
  }
})();
for (const btn of document.querySelectorAll('[data-open="rules"]')) {
  btn.addEventListener('click', () => openOverlay('rules'));
}

/* ---------------------------------------------------------------- 홈 */

function showHome() {
  leaveGameState();
  setUrlRoom(null);
  show('home');
  const best = bestScore();
  $('home-best').textContent = best === null ? '' : `혼자 하기 최고 기록 ${best}점`;
  const soloBtn = document.querySelector('[data-go="solo"]');
  const inProgress = hasSoloInProgress();
  soloBtn.textContent = inProgress ? '혼자 하기 이어서' : '혼자 하기';
  $('solo-new').hidden = !inProgress;
}

$('solo-new').addEventListener('click', () => {
  confirmExit('하던 게임을 버리고 처음부터 새로 할까요? 지금까지 적은 점수는 사라져요.', () => {
    clearSoloSaves();
    pickSolo();
  }, '새로 하기');
});

/* 혼자 하기: 기본전 / 아이템전 고르기 (새로 시작할 때만) */
const SOLO_ITEMS_KEY = 'yacht.solo.items';
function lastSoloItems() {
  try {
    return localStorage.getItem(SOLO_ITEMS_KEY) === '1';
  } catch {
    return false;
  }
}
function pickSolo() {
  const last = lastSoloItems();
  for (const b of document.querySelectorAll('.solo-opt')) {
    b.setAttribute('aria-checked', String((b.dataset.soloItems === '1') === last));
  }
  openOverlay('solo-pick');
  document.querySelector(`.solo-opt[data-solo-items="${last ? 1 : 0}"]`)?.focus();
}
for (const btn of document.querySelectorAll('.solo-opt')) {
  btn.addEventListener('click', () => {
    const items = btn.dataset.soloItems === '1';
    try {
      localStorage.setItem(SOLO_ITEMS_KEY, items ? '1' : '0');
    } catch {
      // 저장 못 해도 진행
    }
    closeOverlay('solo-pick');
    startSolo({ fresh: true, items });
  });
}

let homeDiceDone = false;
function paintHomeDice() {
  const box = $('home-dice');
  box.replaceChildren();
  [6, 6, 6, 6, 6].forEach((face, i) => {
    const die = makeDie(face);
    if (!homeDiceDone) {
      die.classList.add('rolling');
      die.style.animationDelay = `${120 + i * 70}ms`;
      die.style.animationDuration = '.7s';
    }
    box.append(die);
  });
  homeDiceDone = true;
}

for (const btn of document.querySelectorAll('[data-go]')) {
  btn.addEventListener('click', () => {
    const to = btn.dataset.go;
    if (to === 'home') showHome();
    else if (to === 'solo') {
      if (hasSoloInProgress()) startSolo();
      else pickSolo();
    }
    else if (to === 'online') showOnline();
    else if (to === 'ranking') showRanking();
    else if (to === 'closet') showCloset();
    else if (to === 'stats') showStats();
  });
}

/* ---------------------------------------------------------------- 게임 화면 (공용) */

const ui = {
  /** 'solo' | 'online' | null */
  kind: null,
  armed: null,
  lastRollSeq: null,
  /** 같이 하기: 내가 누른 고정 상태 { key, held } (서버 답이 오기 전에도 화면에 유지) */
  heldLocal: null,
  lastMatch: null,
  lastScoredKey: null,
  lastTurnKey: null,
  resultShownFor: null,
  model: null,
  /** 아이템전: 고르는 중인 아이템 ('flip' 주사위 고르기, 'erase' 칸 고르기) */
  itemMode: null,
  /** 칸 지우기: 한 번 누른 칸 (한 번 더 누르면 지운다) */
  eraseArmed: null,
  /** 주사위 뒤집기: 한 번 누른 주사위 (한 번 더 누르면 뒤집는다) */
  flipPick: null,
  lastItemKey: null,
};

const diceButtons = [];
for (let i = 0; i < 5; i++) {
  const b = makeDie(0, 'button');
  b.type = 'button';
  b.addEventListener('click', () => onHold(i));
  b.addEventListener('animationend', (ev) => {
    if (ev.animationName === 'die-flip') b.classList.remove('flipped');
    else b.classList.remove('rolling');
  });
  diceButtons.push(b);
}
$('dice').append(...diceButtons);

$('roll-btn').addEventListener('click', () => {
  const m = ui.model;
  if (!m) return;
  if (m.finished) {
    showResult(true);
    return;
  }
  onRoll();
});

$('game-exit').addEventListener('click', () => {
  if (ui.kind === 'solo') {
    if (solo && filledCount(solo.sheet) > 0 && !solo.done) {
      confirmExit('처음 화면으로 갈까요? 하던 게임은 저장돼서 나중에 이어서 할 수 있어요.', showHome);
    } else {
      showHome();
    }
  } else if (ui.kind === 'online') {
    if (room.view?.phase === 'playing' && !room.view.spectator) {
      confirmExit('게임 중에 나가면 기권이에요. 나갈까요?', leaveRoom);
    } else {
      leaveRoom();
    }
  }
});

$('game-restart').addEventListener('click', () => {
  if (ui.kind !== 'solo' || !solo) return;
  const restart = () => {
    closeOverlay('result');
    pickSolo();
  };
  const started = filledCount(solo.sheet) > 0 || solo.rollsLeft < ROLLS_PER_TURN;
  if (started && !solo.done) {
    confirmExit('지금 게임을 그만두고 처음부터 다시 할까요? 지금까지 적은 점수는 사라져요.', restart, '다시 하기');
  } else {
    restart();
  }
});

document.addEventListener('keydown', (ev) => {
  if ($('game').hidden || ev.target.closest('input') || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (document.querySelector('.overlay:not([hidden])')) return;
  if (ev.key === ' ' || ev.key === 'r' || ev.key === 'R') {
    if (ev.key === ' ' && ev.target.closest('button')) return;
    ev.preventDefault();
    if (ui.model?.canRoll) onRoll();
  } else if (/^[1-5]$/.test(ev.key)) {
    onHold(Number(ev.key) - 1);
  }
});

/* 포글: 키보드만으로도 시작하고 굴리고 칸을 고를 수 있게 (Enter, 화살표) */
if (POGL) {
  document.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat || ev.target.closest?.('input, textarea')) return;
    if (document.querySelector('.overlay:not([hidden])')) return;
    const onControl = !!ev.target.closest?.('button, a');
    if (ev.key === 'Enter' && !onControl && !$('home').hidden) {
      ev.preventDefault();
      document.querySelector('#home [data-go="solo"]').click();
      return;
    }
    if ($('game').hidden) return;
    if (ev.key === 'Enter' && !onControl) {
      ev.preventDefault();
      $('roll-btn').click();
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const cells = [...document.querySelectorAll('#sheet button.cell')];
      if (!cells.length) return;
      ev.preventDefault();
      const at = cells.indexOf(document.activeElement);
      const step = ev.key === 'ArrowDown' ? 1 : -1;
      const next = at < 0 ? (step > 0 ? 0 : cells.length - 1) : (at + step + cells.length) % cells.length;
      cells[next].focus();
    }
  });
}

function onRoll() {
  if (!ui.model?.canRoll || isRolling()) return;
  ui.armed = null;
  ui.itemMode = null;
  ui.eraseArmed = null;
  if (ui.kind === 'solo') {
    // 서버에서 굴리는 판은 결과를 기다리지 않고 바로 굴러가기 시작한다.
    if (solo.online) startRolling({ ...ui.model, rollsLeft: ui.model.rollsLeft - 1 }, { pending: true });
    soloAction(() => solo.roll());
  } else {
    startRolling({ ...ui.model, rollsLeft: ui.model.rollsLeft - 1 }, { pending: true });
    if (!room.conn?.send({ type: 'roll', held: [...ui.model.held] })) stopRolling();
  }
}

function onHold(i) {
  if (ui.itemMode === 'flip') {
    if (!ui.model?.items?.can.flip || rollAnim.pending || isRolling()) return;
    if (ui.flipPick !== i) {
      // 처음 누르면 고르기만 한다 (다른 색 테두리). 한 번 더 누르면 뒤집는다.
      ui.flipPick = i;
      renderGame(ui.model);
      return;
    }
    ui.itemMode = null;
    ui.flipPick = null;
    if (ui.kind === 'solo') soloItemAction('flip', i);
    else room.conn?.send({ type: 'item', item: 'flip', index: i });
    return;
  }
  // 결과를 기다리는 중에는 눈을 모르니 막고, 결과가 온 뒤 주사위가 멈추는 중에는 바로 받는다.
  if (!ui.model?.canHold || rollAnim.pending) return;
  ui.armed = null;
  if (ui.kind === 'solo') {
    solo.toggleHold(i);
    sfx(solo.held[i] ? 'hold' : 'unhold');
    renderSolo();
  } else {
    // 바로 보여주고, 서버 상태가 오면 그걸로 맞춘다.
    const held = !ui.model.held[i];
    sfx(held ? 'hold' : 'unhold');
    ui.model.held[i] = held;
    ui.heldLocal = { key: ui.model.heldKey, held: [...ui.model.held] };
    diceButtons[i].classList.toggle('held', held);
    diceButtons[i].setAttribute('aria-pressed', String(held));
    room.conn?.send({ type: 'hold', index: i, held });
  }
}

/* 아이템전: 아이템 버튼 */
function onItem(id) {
  const m = ui.model;
  if (!m?.items || isRolling() || rollAnim.pending) return;
  if (ui.itemMode === id) {
    // 다시 누르면 고르기 취소
    ui.itemMode = null;
    ui.eraseArmed = null;
    renderGame(m);
    return;
  }
  if (!m.items.can[id]) {
    toast(m.items.why[id] ?? '지금은 쓸 수 없어요');
    return;
  }
  ui.armed = null;
  ui.eraseArmed = null;
  if (id === 'attack') {
    ui.itemMode = null;
    pickAttackTarget(m.items.targets ?? []);
    return;
  }
  if (id === 'reroll') {
    ui.itemMode = null;
    if (ui.kind === 'solo') soloItemAction('reroll');
    else room.conn?.send({ type: 'item', item: 'reroll' });
    haptic?.('light');
    return;
  }
  ui.itemMode = id;
  renderGame(m);
}

/** 공격: 상대를 고르고 '공격!'을 눌러야 시작한다 (한 명뿐이면 미리 골라 둔다) */
let attackChoice = null;
function pickAttackTarget(targets) {
  const box = $('attack-targets');
  box.replaceChildren();
  attackChoice = targets.length === 1 ? targets[0].seat : null;
  const go = $('attack-go');
  const paint = () => {
    for (const b of box.children) b.setAttribute('aria-pressed', String(Number(b.dataset.seat) === attackChoice));
    go.disabled = attackChoice === null;
  };
  for (const t of targets) {
    const b = el('button', 'attack-target');
    b.type = 'button';
    b.dataset.seat = String(t.seat);
    b.append(miniAvatar(t.avatar, 40), el('span', 'nm', t.name), el('span', 'ck'));
    b.addEventListener('click', () => {
      attackChoice = t.seat;
      paint();
    });
    box.append(b);
  }
  paint();
  openOverlay('attack-pick');
}
$('attack-go').addEventListener('click', () => {
  if (attackChoice === null) return;
  closeOverlay('attack-pick');
  if (!ui.model?.items?.can.attack) return;
  room.conn?.send({ type: 'item', item: 'attack', target: attackChoice });
  haptic?.('medium');
});

/**
 * 공격 연출 (같이 하는 사람·관전자 모두): 공격받는 사람의 점수판 12칸을 한 줄씩 띄우고,
 * 빨간 표시가 위아래로 돌다가 점점 느려지며 한 칸에서 멈춘 뒤 지우개가 그 칸 점수를 지운다.
 * 칸은 서버가 이미 골라 지운 뒤라, 화면은 그 칸에서 멈추도록 돌기만 한다.
 */
let attackTimer = null;
function playAttack(view, ev) {
  const nameOf = (seat) => (seat === view.you ? '나' : view.players[seat]?.name ?? '');
  const sheet = view.game.sheets.find((s) => s.seat === ev.targetSeat)?.scores ?? {};
  const scores = { ...sheet };
  if (ev.score !== null && ev.score !== undefined) scores[ev.category] = ev.score; // 지워지기 전 점수로 보여 준다
  const targetMe = ev.targetSeat === view.you;

  $('atk-title').replaceChildren(itemIcon('attack'), el('span', '', ev.seat === view.you ? '공격!' : `${nameOf(ev.seat)}의 공격!`));
  $('atk-target').replaceChildren(
    miniAvatar(view.players[ev.targetSeat]?.avatar, 40),
    el('span', 'nm', targetMe ? '내 점수판' : `${nameOf(ev.targetSeat)}의 점수판`),
  );
  const list = $('atk-list');
  list.replaceChildren();
  const rows = CATEGORIES.map((cat, i) => {
    const r = el('div', `atk-row${i === 6 ? ' lower-start' : ''}`);
    r.append(el('span', 'lb', CATEGORY_INFO[cat].name), el('span', 'vl', scores[cat] === undefined ? '' : String(scores[cat])));
    list.append(r);
    return r;
  });
  const result = $('atk-result');
  result.textContent = '';
  const show = $('attack-show');
  show.classList.remove('done');
  show.hidden = false;
  clearTimeout(attackTimer);

  // 띠리리리: 위에서 아래로 빠르게 돌다가 점점 느려지며 걸린 칸에서 멈춘다 (약 3초)
  const final = CATEGORIES.indexOf(ev.category);
  const start = Math.floor(Math.random() * CATEGORIES.length);
  const steps = CATEGORIES.length * 2 + ((final - start + CATEGORIES.length) % CATEGORIES.length);
  let i = 0;
  const tick = () => {
    rows.forEach((r) => r.classList.remove('hit'));
    rows[(start + i) % CATEGORIES.length].classList.add('hit');
    sfx('spin', 0, i);
    if (i < steps) {
      i += 1;
      const t = i / steps;
      attackTimer = setTimeout(tick, 40 + 180 * t * t * t);
      return;
    }
    // 멈춤 → 지우개
    const row = rows[final];
    row.classList.remove('hit');
    row.classList.add('picked');
    sfx('hit');
    const empty = ev.score === null || ev.score === undefined;
    attackTimer = setTimeout(() => {
      sfx(empty ? 'erase' : 'wipe');
      const eraser = itemIcon('erase', 'atk-eraser');
      row.querySelector('.vl').append(eraser);
      row.classList.add('erasing');
      if (targetMe) haptic?.('heavy');
      attackTimer = setTimeout(() => {
        eraser.remove();
        const cname = CATEGORY_INFO[ev.category].name;
        if (ev.score === null || ev.score === undefined) {
          // 빈 칸: 지울 점수가 없다
          row.classList.remove('erasing');
          row.querySelector('.vl').append(el('span', 'atk-none', '!'));
          sfx('none');
          result.textContent = '지울 점수가 없어요';
        } else {
          row.classList.add('erased');
          result.textContent = `${cname}의 점수를 지웠어요`;
        }
        show.classList.add('done');
        attackTimer = setTimeout(() => {
          show.hidden = true;
        }, 2000);
      }, 1100);
    }, 450);
  };
  tick();
}
$('attack-show').addEventListener('click', () => {
  if ($('attack-show').classList.contains('done')) {
    clearTimeout(attackTimer);
    $('attack-show').hidden = true;
  }
});

/** 다 쓴 아이템을 포인트로 한 번 더 산다 (로그인한 사람만, 한 판에 종류별로 한 번). */
function onBuy(id) {
  const it = GAME_ITEM[id];
  const me = currentUser();
  if (!me) {
    toast(POGL ? '지금은 살 수 없어요. 잠시 후 다시 눌러 주세요' : '로그인하면 포인트로 아이템을 한 번 더 살 수 있어요');
    return;
  }
  const points = me.points ?? 0;
  const cost = itemBuyCost(id);
  if (points < cost) {
    toast(`포인트가 부족해요 (${points}P / ${cost}P)`);
    return;
  }
  confirmExit(
    `${it.full}를 ${cost}포인트로 한 번 더 살까요? 한 판에 한 번만 살 수 있어요.\n\n지금 ${points}포인트 → 산 뒤 ${points - cost}포인트`,
    () => {
      if (ui.kind !== 'solo') {
        room.conn?.send({ type: 'buy', item: id });
        return;
      }
      soloAction(async () => {
        const balance = await solo.buy(id);
        if (typeof balance === 'number') updatePoints(balance);
        sfx('coin');
        toast(`${it.full}를 샀어요 (-${cost}P)`);
      });
    },
    `${cost}P로 사기`,
    { cancelText: '취소', danger: false },
  );
}

function onErase(cat) {
  const m = ui.model;
  if (ui.itemMode !== 'erase' || !m?.items?.can.erase) return;
  if (ui.eraseArmed !== cat) {
    ui.eraseArmed = cat;
    renderGame(m);
    return;
  }
  ui.itemMode = null;
  ui.eraseArmed = null;
  if (ui.kind === 'solo') soloItemAction('erase', cat);
  else room.conn?.send({ type: 'item', item: 'erase', category: cat });
}

/** 혼자 하기: 아이템 쓰기 (서버 확인 뒤 알림·뒤집기 움직임) */
function soloItemAction(item, arg) {
  const before = item === 'flip' ? solo.dice[arg] : null;
  soloAction(async () => {
    await solo.useItem(item, arg);
    sfx(item);
    if (item === 'reroll') toast('한 번 더 굴릴 수 있어요');
    else if (item === 'erase') toast(`${CATEGORY_INFO[arg].name} 칸을 지웠어요. 나중에 다시 채울 수 있어요`);
    else {
      toast(`주사위 뒤집기 ${before} → ${7 - before}`);
      queueMicrotask(() => {
        const b = diceButtons[arg];
        b.classList.remove('flipped');
        void b.offsetWidth;
        b.classList.add('flipped');
      });
    }
  });
}

function renderItemBar(m) {
  const bar = $('item-bar');
  if (!m.items) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.replaceChildren();
  const kinds = GAME_ITEMS.filter((it) => it.id in m.items.mine);
  bar.style.setProperty('--item-cols', String(kinds.length));
  for (const it of kinds) {
    const left = m.items.mine[it.id] ?? 0;
    const b = el('button', `item-btn${it.attack ? ' attack' : ''}`);
    b.type = 'button';
    b.append(itemIcon(it.id), el('span', 'item-nm', it.name));
    // 다 쓴 아이템: 한 판에 한 번 포인트로 더 살 수 있다
    const buyable = left <= 0 && !m.items.bought[it.id] && m.items.canBuy;
    if (buyable) {
      b.classList.add('buy');
      b.append(el('span', 'item-ct', `${itemBuyCost(it.id)}P`));
    } else if (left <= 0) {
      b.classList.add('used');
      b.append(el('span', 'item-ct', '씀'));
    } else {
      b.append(el('span', 'item-ct', `${left}`));
    }
    const usable = left > 0 && m.items.can[it.id];
    b.classList.toggle('ready', usable);
    b.classList.toggle('active', ui.itemMode === it.id);
    b.setAttribute('aria-pressed', String(ui.itemMode === it.id));
    b.setAttribute('aria-label', buyable ? `${it.full} ${itemBuyCost(it.id)}포인트로 한 번 더 사기` : `${it.full} ${left > 0 ? `${left}개 남음` : '다 씀'}`);
    b.disabled = buyable ? false : left <= 0 || !m.items.myTurn || m.finished;
    b.addEventListener('click', () => (buyable ? onBuy(it.id) : onItem(it.id)));
    bar.append(b);
  }
}

function onPick(cat) {
  const m = ui.model;
  if (!m?.canScore || isRolling()) return;
  if (ui.itemMode) return;
  if (ui.armed !== cat) {
    ui.armed = cat;
    renderGame(m);
    return;
  }
  ui.armed = null;
  if (ui.kind === 'solo') {
    soloAction(async () => {
      const result = await solo.score(cat);
      if (result) soloResult = result;
    });
  } else {
    room.conn?.send({ type: 'score', category: cat });
  }
}

/**
 * 게임 화면 그리기.
 * model: { round, turn: {name, cls, me} | null, deadline, now(), dice, held, rollsLeft, rollSeq,
 *          canRoll, canHold, canScore, finished, columns: [...], previewCol, teams, waitingText }
 */
function renderGame(m) {
  ui.model = m;
  if (ui.itemMode !== 'flip') ui.flipPick = null;
  $('game-restart').hidden = ui.kind !== 'solo';
  // 아이템전에서 칸 지우기로 12턴을 넘기면 '추가 턴'으로 보여 준다
  const extra = m.round > CATEGORIES.length ? m.round - CATEGORIES.length : 0;
  $('round-now').textContent = extra ? `+${extra}` : String(m.round);
  $('round-of').textContent = extra ? '추가 턴' : `/ ${CATEGORIES.length}`;

  // 차례 표시
  const turn = $('turn-label');
  turn.replaceChildren();
  if (m.turn) {
    turn.append(m.turn.avatar ? miniAvatar(m.turn.avatar, 30) : pennant(m.turn.cls));
    if (POGL && m.turn.pass && !m.turn.me) {
      // 별은 이름 바로 뒤, '차례' 앞
      const label = markPass(el('span', 'turn-name', m.turn.name), true);
      label.append(el('span', 'turn-word', '차례'));
      turn.append(label);
    } else {
      turn.append(el('span', '', m.turn.me ? '내 차례' : `${m.turn.name} 차례`));
    }
  } else if (m.finished) {
    turn.append(el('span', '', '게임 끝'));
  }
  // 관전 인원: 누르면 누가 보고 있는지 목록이 뜬다.
  if (m.watching || m.watchers > 0) {
    const tag = el('button', 'tag watch', m.watching ? `관전 중 · ${m.watchers}명` : `관전 ${m.watchers}`);
    tag.type = 'button';
    tag.setAttribute('aria-label', `관전 ${m.watchers}명 보기`);
    tag.addEventListener('click', () => {
      renderWatcherList();
      openOverlay('watchers');
    });
    turn.append(tag);
  }

  // 주사위
  const rolled = ui.lastRollSeq !== null && m.rollSeq > ui.lastRollSeq;
  ui.lastRollSeq = m.rollSeq;
  if (rolled) {
    if (rollAnim.pending) settleRolling();
    else startRolling(m);
  }
  const rolling = isRolling();
  diceButtons.forEach((b, i) => {
    if (!rollAnim.dice.has(i)) paintDie(b, m.dice[i] ?? 0);
    b.classList.toggle('held', !!m.held[i] && m.rollsLeft < ROLLS_PER_TURN);
    const flipping = ui.itemMode === 'flip' && !!m.items?.can.flip;
    b.disabled = !(m.canHold || flipping) || rollAnim.pending;
    b.classList.toggle('pick-flip', flipping && ui.flipPick !== i);
    b.classList.toggle('flip-sel', flipping && ui.flipPick === i);
    b.setAttribute('aria-pressed', String(!!m.held[i]));
  });

  // 안내 문구
  let hint = '';
  if (rolling) hint = '데구르르…';
  else if (m.finished) hint = '게임이 끝났어요';
  else if (!m.turn?.me) hint = m.waitingText ?? '';
  else if (ui.itemMode === 'flip' && ui.flipPick !== null) {
    const d = m.dice[ui.flipPick];
    hint = `한 번 더 누르면 뒤집어요 (${d} → ${7 - d})`;
  } else if (ui.itemMode === 'flip') hint = '뒤집을 주사위를 골라요 (1↔6, 2↔5, 3↔4)';
  else if (ui.itemMode === 'erase' && ui.eraseArmed) hint = `한 번 더 누르면 ${CATEGORY_INFO[ui.eraseArmed].name} 칸을 지워요`;
  else if (ui.itemMode === 'erase') hint = '점수판에서 지울 내 칸을 눌러요';
  else if (ui.armed) hint = `한 번 더 누르면 ${CATEGORY_INFO[ui.armed].name}에 ${scoreFor(ui.armed, m.dice)}점을 적어요`;
  else if (m.rollsLeft === ROLLS_PER_TURN) hint = '주사위를 굴려서 시작해요';
  else if (m.rollsLeft > 0) hint = '남길 주사위를 눌러 고정하거나, 점수판에서 칸을 골라요';
  else hint = '점수판에서 적을 칸을 골라요';
  const hintBox = $('tray-hint');
  hintBox.replaceChildren();
  if (!rolling && !m.finished && m.turn && !m.turn.me && m.turn.avatar) {
    hintBox.classList.add('with-av');
    hintBox.append(miniAvatar(m.turn.avatar, 44), el('span', '', hint));
  } else {
    hintBox.classList.remove('with-av');
    hintBox.textContent = hint;
  }

  // 굴리기 버튼
  const btn = $('roll-btn');
  const label = $('roll-label');
  btn.disabled = rolling || !(m.canRoll || m.finished);
  if (m.finished) label.textContent = '결과 보기';
  else if (m.watching) label.textContent = '관전 중';
  else if (!m.turn?.me) label.textContent = '기다리는 중';
  else if (m.rollsLeft === ROLLS_PER_TURN) label.textContent = '굴리기';
  else if (m.bonusRoll && m.rollsLeft > 0) label.textContent = '한 번 더 굴리기';
  else if (m.rollsLeft > 0) label.textContent = '다시 굴리기';
  else label.textContent = '칸을 골라 적어요';
  $('roll-pips').hidden = m.finished || !m.turn?.me;
  // 관전 중에는 굴리기 대신 응원 버튼
  const cheering = !!m.cheers && !m.finished;
  btn.hidden = cheering;
  renderCheerRow(cheering ? m.cheers : null);
  // 굴린 횟수 점. '한 번 더 굴리기'를 쓰면 점 하나가 더 붙는다.
  const pips = $('roll-pips');
  const pipCount = ROLLS_PER_TURN + (m.bonusRoll ? 1 : 0);
  while (pips.children.length < pipCount) pips.append(el('i'));
  while (pips.children.length > pipCount) pips.lastElementChild.remove();
  [...pips.children].forEach((pip, i) => {
    pip.classList.toggle('used', i < pipCount - m.rollsLeft);
    pip.classList.toggle('bonus', i === ROLLS_PER_TURN);
  });
  renderItemBar(m);

  renderSheet(m, rolling);
  updateTimer();
}

/* 굴리는 애니메이션: 고정 안 한 주사위가 굴러 들어오면서 눈이 바뀌다가 하나씩 멈춘다. */
const rollAnim = { dice: new Set(), timers: [], until: 0, pending: false, waiting: new Map(), endAt: 0, guard: null };
/** 결과를 기다리며 눈을 돌리는 시간의 최대치. 이 안에 결과가 안 오면 지금 눈으로 멈춘다. */
const PENDING_MAX_MS = 4000;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function isRolling() {
  return rollAnim.dice.size > 0;
}

function stopRolling() {
  clearTimeout(rollAnim.guard);
  rollAnim.guard = null;
  for (const t of rollAnim.timers) clearTimeout(t);
  for (const t of rollAnim.waiting.values()) clearInterval(t);
  rollAnim.timers = [];
  rollAnim.waiting.clear();
  rollAnim.dice.clear();
  rollAnim.pending = false;
  for (const b of diceButtons) b.classList.remove('rolling', 'waiting');
  $('tray').classList.remove('landing');
}

/**
 * 굴리기 애니메이션. 고정 안 한 주사위가 굴러 들어오면서 눈이 바뀌다가 하나씩 멈춘다.
 * pending이면 결과(눈)를 아직 모르는 상태로 먼저 굴리기 시작한다. 결과가 오면 settleRolling()이 멈춘다.
 */
function startRolling(m, { pending = false } = {}) {
  stopRolling();
  const moving = diceButtons.map((_, i) => i).filter((i) => !(m.held[i] && m.rollsLeft < ROLLS_PER_TURN - 1));
  // 시간 초과로 대신 굴리고 바로 다음 차례로 넘어간 경우는 보여줄 주사위가 없다.
  if (moving.length === 0 || m.rollsLeft === ROLLS_PER_TURN) return;
  sfx('roll');
  if (reducedMotion.matches) {
    if (!pending && isYacht(m.dice)) celebrateYacht(m.turn);
    return;
  }
  rollAnim.pending = pending;
  if (pending) {
    // 안전장치: 요청이 서버에 닿지 못했거나(연결 끊김 등) 결과가 오지 않으면 눈이 계속 돌지 않게 멈춘다.
    rollAnim.guard = setTimeout(() => {
      if (!rollAnim.pending) return;
      settleRolling();
      // 같이 하기: 굴리기에 답이 없으면 연결이 끊겼을 수 있으니 확인한다(죽은 연결이면 새로 연결).
      if (ui.kind !== 'solo') room.conn?.checkAlive();
    }, PENDING_MAX_MS);
  }

  const tray = $('tray');
  void tray.offsetWidth;
  tray.classList.add('landing');

  let longest = 0;
  moving.forEach((i, order) => {
    const b = diceButtons[i];
    rollAnim.dice.add(i);
    const ms = 620 + order * 90 + Math.floor(Math.random() * 80);
    longest = Math.max(longest, ms);
    const dir = Math.random() < 0.5 ? -1 : 1;
    b.style.setProperty('--roll-ms', `${ms}ms`);
    b.style.setProperty('--from-x', `${-(40 + Math.random() * 50)}px`);
    b.style.setProperty('--spin', `${dir * (360 + Math.floor(Math.random() * 360))}deg`);
    b.classList.remove('rolling', 'waiting');
    void b.offsetWidth; // 애니메이션 다시 시작
    b.classList.add('rolling');
    b.disabled = true;

    // 눈이 처음엔 빠르게, 점점 느리게 바뀌다가 진짜 눈에서 멈춘다.
    let elapsed = 0;
    let gap = 45;
    let face = 1 + Math.floor(Math.random() * 6);
    while (elapsed + gap < ms * 0.78) {
      elapsed += gap;
      face = (face + 1 + Math.floor(Math.random() * 5)) % 6 || 6;
      const f = face;
      rollAnim.timers.push(setTimeout(() => paintDie(b, f), elapsed));
      gap = Math.min(gap * 1.22, 160);
    }
    rollAnim.timers.push(setTimeout(() => {
      if (rollAnim.pending) {
        // 결과가 아직 안 왔으면 제자리에서 흔들리며 눈이 계속 바뀐다.
        b.classList.add('waiting');
        let f = Number(b.dataset.face) || 1;
        rollAnim.waiting.set(i, setInterval(() => {
          f = (f + 1 + Math.floor(Math.random() * 5)) % 6 || 6;
          paintDie(b, f);
        }, 110));
        return;
      }
      landDie(i);
    }, Math.round(ms * 0.8)));
    rollAnim.timers.push(setTimeout(() => b.classList.remove('rolling'), ms + 20));
  });
  rollAnim.endAt = performance.now() + longest;
}

/** 주사위 하나를 진짜 눈으로 멈춘다. 마지막 주사위면 화면을 다시 그리고, 야추면 축하한다. */
function landDie(i) {
  const b = diceButtons[i];
  clearInterval(rollAnim.waiting.get(i));
  rollAnim.waiting.delete(i);
  b.classList.remove('waiting');
  rollAnim.dice.delete(i);
  paintDie(b, ui.model?.dice[i] ?? 0);
  if (isRolling()) return;
  $('tray').classList.remove('landing');
  if (!ui.model) return;
  renderGame(ui.model);
  if (isYacht(ui.model.dice)) {
    const who = ui.model.turn;
    // 굴러 들어오는 움직임이 끝난 뒤에 축하한다.
    rollAnim.timers.push(setTimeout(() => celebrateYacht(who), Math.max(0, rollAnim.endAt - performance.now()) + 60));
  }
}

/** 먼저 굴리기 시작한 주사위의 결과가 왔다. 흔들리며 기다리던 주사위는 하나씩 멈추고, 아직 굴러가는 주사위는 원래 시간에 멈춘다. */
function settleRolling() {
  rollAnim.pending = false;
  clearTimeout(rollAnim.guard);
  rollAnim.guard = null;
  [...rollAnim.waiting.keys()].forEach((i, n) => {
    clearInterval(rollAnim.waiting.get(i));
    rollAnim.waiting.set(i, undefined);
    rollAnim.timers.push(setTimeout(() => landDie(i), 70 + n * 90));
  });
}

function isYacht(dice) {
  return dice.length === 5 && dice[0] > 0 && dice.every((d) => d === dice[0]);
}

/*
 * 관전자 응원·야유.
 * 응원(무료): 그 팀(사람) 점수판 위로 깃발 팡파레.
 * 야유(로그인, 포인트 차감): 뿅망치로 때리기, 바나나 껍질 던지기.
 * 서버가 방 안 모두에게 보내서 참가자 화면에도 똑같이 보인다.
 */
const WATCH_ACTIONS = [
  { id: 'cheer', name: '응원', cost: 0 },
  ...Object.entries(JEERS).map(([id, j]) => ({ id, name: j.short, cost: j.cost })),
];
let cheerKey = '';
function renderCheerRow(cheers) {
  const row = $('cheer-row');
  row.hidden = !cheers;
  const me = currentUser();
  const action = ui.watchAction ?? 'cheer';
  const key = cheers ? `${action}|${me ? me.points : '-'}|${cheers.map((c) => `${c.target}:${c.name}`).join('|')}` : '';
  if (key === cheerKey) return;
  cheerKey = key;
  row.replaceChildren();
  if (!cheers) return;

  const tabs = el('div', 'act-tabs');
  tabs.setAttribute('role', 'radiogroup');
  tabs.setAttribute('aria-label', '관전 액션');
  for (const a of WATCH_ACTIONS) {
    const t = el('button', `act-tab act-${a.id}`);
    t.type = 'button';
    t.setAttribute('role', 'radio');
    t.setAttribute('aria-checked', String(a.id === action));
    t.append(actionIcon(a.id), el('span', '', a.name));
    if (a.cost) t.append(el('small', '', `${a.cost}P`));
    t.addEventListener('click', () => {
      ui.watchAction = a.id;
      renderCheerRow(cheers);
    });
    tabs.append(t);
  }

  const targets = el('div', 'act-targets');
  targets.style.setProperty('--n', String(cheers.length));
  const jeer = action !== 'cheer';
  for (const c of cheers) {
    const b = el('button', `btn btn-cheer ${c.cls}${jeer ? ' jeer' : ''}`);
    b.type = 'button';
    const verb = action === 'cheer' ? '응원' : JEERS[action].short;
    b.append(pennant(c.cls), el('span', '', `${c.name} ${verb}`));
    b.addEventListener('click', () => {
      if (b.classList.contains('cooling')) return;
      if (jeer && !currentUser()) {
        if (POGL) {
          ensureAccount();
          toast('잠시 후 다시 눌러 주세요');
        } else openLogin();
        return;
      }
      const msg = jeer ? { type: 'jeer', action, target: c.target } : { type: 'cheer', target: c.target };
      if (!room.conn?.send(msg)) return;
      b.classList.add('cooling');
      setTimeout(() => b.classList.remove('cooling'), jeer ? 1500 : 800);
    });
    targets.append(b);
  }

  const note = el('p', 'act-note');
  if (!jeer) note.textContent = '응원은 무료예요';
  else if (!me) note.textContent = POGL ? '야유는 포인트를 써요' : '로그인하면 포인트로 야유할 수 있어요';
  else note.textContent = `한 번에 ${JEERS[action].cost}P · 내 포인트 ${me.points.toLocaleString()}P`;
  row.append(tabs, targets, note);
}

function actionIcon(id) {
  const box = el('span', 'act-icon');
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = id === 'hammer' ? HAMMER_SVG : id === 'banana' ? BANANA_SVG : '';
  if (id === 'cheer') box.append(pennant('gold'));
  return box;
}

const HAMMER_SVG = '<svg viewBox="0 0 80 80"><rect x="35" y="30" width="10" height="46" rx="5" fill="#f5c518" stroke="#13234a" stroke-width="3"/><rect x="8" y="6" width="64" height="30" rx="11" fill="#d83a2e" stroke="#13234a" stroke-width="3"/><rect x="8" y="6" width="14" height="30" rx="7" fill="#f5c518" stroke="#13234a" stroke-width="3"/><rect x="58" y="6" width="14" height="30" rx="7" fill="#f5c518" stroke="#13234a" stroke-width="3"/></svg>';
const BANANA_SVG = '<svg viewBox="0 0 120 84"><ellipse cx="60" cy="66" rx="44" ry="9" fill="#13234a" opacity=".18"/><g stroke="#13234a" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"><path d="M56 48 C44 43 26 43 9 52 C6 55 8 60 12 60 C26 60 42 60 56 62 Z" fill="#f7d02c"/><path d="M54 52 C42 50 28 51 16 56 C30 55 42 55 54 57 Z" fill="#fff4c2" stroke="none"/><path d="M62 48 C76 41 94 39 111 46 C114 49 112 54 108 54 C94 56 78 59 64 62 Z" fill="#f7d02c"/><path d="M64 52 C76 48 92 47 104 50 C90 51 78 53 64 57 Z" fill="#fff4c2" stroke="none"/><path d="M55 57 C51 66 46 72 38 77 C35 80 39 83 43 82 C55 77 61 70 65 59 Z" fill="#f2c214"/><path d="M58 60 C55 66 52 71 46 76 C53 73 58 68 61 61 Z" fill="#fff4c2" stroke="none"/><path d="M52 56 C50 44 52 30 58 20 C60 18 64 18 65 21 C68 32 68 46 66 58 C62 61 56 61 52 56 Z" fill="#f7d02c"/><path d="M58 24 C56 34 56 46 57 55" fill="none" stroke="#e0a800" stroke-width="2"/><path d="M59 20 L61 9 C62 6 66 7 66 10 L65 21" fill="#7a5a12"/><circle cx="11" cy="56.5" r="2.4" fill="#6b4e10" stroke="none"/><circle cx="109.5" cy="50.5" r="2.4" fill="#6b4e10" stroke="none"/><circle cx="42" cy="79.5" r="2.4" fill="#6b4e10" stroke="none"/><circle cx="30" cy="51" r="1.6" fill="#a37c17" stroke="none"/><circle cx="88" cy="47" r="1.6" fill="#a37c17" stroke="none"/><circle cx="61" cy="36" r="1.5" fill="#a37c17" stroke="none"/></g></svg>';

/** 응원·야유 대상(팀 또는 사람)의 점수판 머리 위치와 이름. */
function watchTarget(msg) {
  const view = room.view;
  if (!view || $('game').hidden) return null;
  const team = typeof msg.team === 'number' ? msg.team : null;
  const seat = typeof msg.seat === 'number' ? msg.seat : null;
  const sel = team !== null ? `#sheet th[data-team="${team}"]` : `#sheet th[data-seat="${seat}"]`;
  const ths = [...document.querySelectorAll(sel)];
  if (!ths.length) return null;
  const rects = ths.map((th) => th.getBoundingClientRect());
  const left = Math.min(...rects.map((r) => r.left));
  const right = Math.max(...rects.map((r) => r.right));
  const top = Math.min(...rects.map((r) => r.top));
  return {
    x: (left + right) / 2,
    // 점수판 머리가 화면 밖이면 화면 안쪽에서 보여 준다.
    y: Math.min(Math.max(top + 18, 70), innerHeight - 80),
    width: right - left,
    cls: team !== null ? `t${team}` : playerCls(view, seat),
    name: team !== null ? TEAM_NAME[team] : view.players[seat]?.name ?? '',
    mine: team !== null ? view.players[view.you]?.team === team : seat === view.you,
  };
}

function showCheer(msg) {
  const t = watchTarget(msg);
  if (!t) return;
  sfx('cheer');
  const box = el('div', `cheer-burst ${t.cls}`);
  box.setAttribute('aria-hidden', 'true');
  box.style.left = `${t.x}px`;
  box.style.top = `${t.y}px`;
  box.append(el('span', 'shout', `${t.name} 화이팅!`));
  if (!reducedMotion.matches) {
    const spread = Math.max(80, t.width / 2 + 40);
    for (let i = 0; i < 26; i++) {
      const piece = el('i', `pen ${i % 3 === 2 ? 'gold' : t.cls}`);
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
      const dist = 70 + Math.random() * spread;
      piece.style.setProperty('--dx', `${Math.round(Math.cos(angle) * dist)}px`);
      piece.style.setProperty('--dy', `${Math.round(Math.sin(angle) * dist)}px`);
      piece.style.setProperty('--turn', `${(Math.random() < 0.5 ? -1 : 1) * (180 + Math.floor(Math.random() * 360))}deg`);
      piece.style.setProperty('--delay', `${Math.floor(Math.random() * 120)}ms`);
      box.append(piece);
    }
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 1700);
}

function showJeer(msg) {
  const t = watchTarget(msg);
  const j = JEERS[msg.action];
  if (!t || !j) return;
  sfx(msg.action, msg.action === 'hammer' ? 0.33 : 0);
  // 누가 던졌는지는 알 수 없다 (서버도 보내지 않는다).
  toast(`관전석에서 ${t.mine && room.view?.mode !== '2v2' ? '나' : t.name}에게 ${j.verb}`);
  if (t.mine) haptic(msg.action === 'hammer' ? 'heavy' : 'medium', msg.action === 'hammer' ? [30, 40, 60] : 80);

  const box = el('div', `jeer-fx jeer-${msg.action} ${t.cls}`);
  box.setAttribute('aria-hidden', 'true');
  box.style.left = `${t.x}px`;
  box.style.top = `${t.y}px`;
  const word = el('span', 'shout', '뿅!');
  document.body.append(box);
  setTimeout(() => box.remove(), msg.action === 'banana' ? 2600 : 1900);

  if (reducedMotion.matches) {
    if (msg.action === 'hammer') box.append(word);
    else {
      const peel = el('span', 'peel');
      peel.innerHTML = BANANA_SVG;
      box.append(peel);
    }
    return;
  }
  if (msg.action === 'hammer') {
    const ham = el('span', 'hammer');
    ham.innerHTML = HAMMER_SVG;
    box.append(ham);
    // 내려친 순간 글자와 별, 점수판 흔들림
    setTimeout(() => {
      box.append(word);
      for (let i = 0; i < 6; i++) {
        const star = el('i', 'star');
        const a = (Math.PI * 2 * i) / 6;
        star.style.setProperty('--dx', `${Math.round(Math.cos(a) * 46)}px`);
        star.style.setProperty('--dy', `${Math.round(Math.sin(a) * 30)}px`);
        box.append(star);
      }
      const sheet = $('sheet');
      sheet.classList.remove('bonk');
      void sheet.offsetWidth;
      sheet.classList.add('bonk');
      setTimeout(() => sheet.classList.remove('bonk'), 450);
    }, 330);
  } else {
    // 바나나 껍질: 화면 아래에서 빙글빙글 던져져 대상 위에 철퍼덕 떨어지고, 잠시 놓여 있다가 사라진다
    const peel = el('span', 'peel');
    peel.innerHTML = BANANA_SVG;
    box.append(peel);
    const sx = innerWidth / 2 - t.x + (Math.random() - 0.5) * 160;
    const sy = innerHeight - t.y + 60;
    const mx = sx * 0.45;
    const my = Math.min(sy * 0.3, 0) - 150;
    const spin = (Math.random() < 0.5 ? -1 : 1) * 720; // 두 바퀴 돌고 바로 선 채로 떨어진다
    const tilt = Math.round((Math.random() - 0.5) * 24);
    peel.animate(
      [
        { transform: `translate(${sx}px, ${sy}px) rotate(0deg) scale(.7)` },
        { transform: `translate(${mx}px, ${my}px) rotate(${spin * 0.6}deg) scale(1)`, offset: 0.5 },
        { transform: `translate(0, 0) rotate(${spin + tilt}deg) scale(1.05, .82)`, offset: 0.78 },
        { transform: `translate(2px, -3px) rotate(${spin + tilt}deg) scale(.97, 1.04)`, offset: 0.88 },
        { transform: `translate(4px, 0) rotate(${spin + tilt}deg) scale(1)` },
      ],
      { duration: 820, easing: 'cubic-bezier(.3,.55,.45,1)', fill: 'forwards' },
    );
  }
}

/* 야추 축하: 주사위가 차례로 튀어 오르고, 트레이에 "야추!"가 찍히고, 신호기 깃발이 흩날린다. */
let yachtTimer = null;
function celebrateYacht(who) {
  sfx('yacht');
  const tray = $('tray');
  tray.querySelector('.yacht-stamp')?.remove();
  clearTimeout(yachtTimer);
  diceButtons.forEach((b, i) => b.style.setProperty('--hop-delay', `${i * 70}ms`));
  tray.classList.remove('yacht');
  void tray.offsetWidth;
  tray.classList.add('yacht');

  const stamp = el('div', 'yacht-stamp');
  stamp.setAttribute('role', 'status');
  if (who && !who.me) stamp.append(el('small', '', who.name));
  stamp.append(el('span', '', '야추!'));
  tray.append(stamp);

  if (!reducedMotion.matches) {
    const box = el('div', 'confetti');
    box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 40; i++) {
      const piece = el('i', `pen c${i % 4}`);
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.setProperty('--fall-delay', `${Math.floor(Math.random() * 350)}ms`);
      piece.style.setProperty('--fall-ms', `${1400 + Math.floor(Math.random() * 900)}ms`);
      piece.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 180)}px`);
      piece.style.setProperty('--turn', `${(Math.random() < 0.5 ? -1 : 1) * (240 + Math.floor(Math.random() * 480))}deg`);
      box.append(piece);
    }
    document.body.append(box);
    setTimeout(() => box.remove(), 2800);
    if (who?.me) haptic('heavy', [40, 60, 90]);
  }

  yachtTimer = setTimeout(() => {
    stamp.remove();
    tray.classList.remove('yacht');
  }, 2100);
}

function tdClass(c) {
  return [c.now ? 'now' : '', c.teamStart ? 'team-start' : ''].join(' ').trim();
}

function renderSheet(m, rolling = false) {
  const table = $('sheet');
  const focused = document.activeElement?.closest?.('#sheet button')?.dataset.cat;
  table.replaceChildren();
  const cols = m.columns;
  table.style.setProperty('--col-w', `${Math.max(14, Math.floor(60 / cols.length))}%`);

  const thead = el('thead');
  const hr = el('tr');
  hr.append(el('th', '', ''));
  for (const c of cols) {
    const th = el('th', [c.now ? 'now' : '', c.teamStart ? 'team-start' : ''].join(' ').trim());
    if (c.seat !== undefined) th.dataset.seat = String(c.seat);
    if (c.team !== undefined && c.team !== null) th.dataset.team = String(c.team);
    const ph = el('div', 'ph');
    // 상태 줄은 비어 있어도 자리를 차지해서 머리글 높이를 맞춘다.
    if (c.avatar) {
      // 아바타 아래에 자리 색 띠를 둘러 누구 열인지 구분한다.
      const av = miniAvatar(c.avatar, 40);
      av.classList.add('ring', c.cls);
      ph.append(av);
    } else {
      ph.append(pennant(c.cls));
    }
    ph.append(markPass(el('span', 'nm', c.name), c.pass), el('span', 'st', c.status || '\u00a0'));
    if (c.items) {
      // 아이템전: 남은 아이템을 작은 아이콘으로 (쓴 것은 흐리게)
      const row = el('span', 'it-mini');
      for (const it of GAME_ITEMS.filter((x) => x.id in c.items)) {
        const ic = itemIcon(it.id, `it-dot${it.attack ? ' atk' : ''}`);
        if (!c.items[it.id]) ic.classList.add('gone');
        row.append(ic);
      }
      row.setAttribute('aria-label', `남은 아이템: ${GAME_ITEMS.filter((it) => c.items[it.id]).map((it) => it.full).join(', ') || '없음'}`);
      ph.append(row);
    }
    th.append(ph);
    hr.append(th);
  }
  thead.append(hr);
  table.append(thead);

  const tbody = el('tbody');
  const addCatRow = (cat) => {
    const tr = el('tr');
    const th = el('th', 'cat');
    th.scope = 'row';
    th.append(el('span', 'cat-name', CATEGORY_INFO[cat].name), el('span', 'cat-hint', CATEGORY_INFO[cat].hint));
    tr.append(th);
    cols.forEach((c, i) => {
      const td = el('td', tdClass(c));
      const value = c.scores[cat];
      const erasing = ui.itemMode === 'erase' && m.previewCol === i && !rolling;
      if (value !== undefined && erasing) {
        // 칸 지우기: 내 점수판의 적은 칸을 눌러 지운다
        td.classList.add('filled');
        const b = el('button', `cell erasable${ui.eraseArmed === cat ? ' armed' : ''}`);
        b.append(el('span', 'ev', String(value)));
        b.type = 'button';
        b.dataset.cat = cat;
        b.setAttribute('aria-label', `${CATEGORY_INFO[cat].name} ${value}점 지우기`);
        b.addEventListener('click', () => onErase(cat));
        td.append(b);
      } else if (value !== undefined) {
        td.classList.add('filled'); // 기록한 칸은 배경색으로 구분
        const cell = el('div', 'cell', String(value));
        if (c.just === cat) cell.classList.add('just');
        td.append(cell);
      } else if (m.previewCol === i && m.canScore && !rolling && !erasing) {
        const s = scoreFor(cat, m.dice);
        // 아직 적지 않은 '적을 수 있는 점수'는 점선 테두리 안에 보여 준다.
        const b = el('button', `cell preview${s === 0 ? ' zero' : ''}${ui.armed === cat ? ' armed' : ''}`);
        b.append(el('span', 'pv', String(s)));
        b.type = 'button';
        b.dataset.cat = cat;
        b.setAttribute('aria-label', `${CATEGORY_INFO[cat].name}에 ${s}점 적기`);
        b.addEventListener('click', () => onPick(cat));
        td.append(b);
      } else {
        td.append(el('div', 'cell', ''));
      }
      tr.append(td);
    });
    tbody.append(tr);
  };

  const addSubRow = (label, values, cls = 'sub') => {
    const tr = el('tr', cls);
    const th = el('th', 'cat', label);
    th.scope = 'row';
    tr.append(th);
    cols.forEach((c, i) => {
      const td = el('td', tdClass(c));
      const v = values(c, i);
      const cell = el('div', 'cell', v.text);
      if (v.cls) cell.classList.add(v.cls);
      td.append(cell);
      tr.append(td);
    });
    tbody.append(tr);
  };

  for (const cat of UPPER) addCatRow(cat);
  addSubRow('상단 합계', (c) => ({ text: `${c.upper} / ${UPPER_BONUS_THRESHOLD}` }));
  addSubRow('보너스', (c) => {
    if (c.bonus) return { text: `+${UPPER_BONUS}`, cls: 'bonus-got' };
    const upperDone = UPPER.every((cat) => c.scores[cat] !== undefined);
    return { text: upperDone ? '0' : '' };
  }, 'sub divider');
  for (const cat of CATEGORIES.filter((c) => !UPPER.includes(c))) addCatRow(cat);
  addSubRow('총점', (c) => ({ text: String(c.total) }), 'total');

  if (m.teams) {
    const tr = el('tr', 'total team-total');
    const th = el('th', 'cat', '팀 합계');
    th.scope = 'row';
    tr.append(th);
    for (const t of m.teams) {
      const td = el('td', t.team === 1 ? 'team-start' : '');
      td.colSpan = t.span;
      td.append(el('div', 'cell', String(t.total)));
      tr.append(td);
    }
    tbody.append(tr);
  }

  table.append(tbody);
  if (focused) table.querySelector(`button[data-cat="${focused}"]`)?.focus();
}

function updateTimer() {
  const m = ui.model;
  const box = $('timer');
  if (!m || !m.deadline || m.finished) {
    box.hidden = true;
    return;
  }
  const total = m.turnMs;
  const left = Math.max(0, m.deadline - m.now());
  box.hidden = false;
  box.classList.toggle('low', left <= 10_000);
  // 내 차례 남은 5초부터 1초마다 째깍
  const sec = Math.ceil(left / 1000);
  if (m.turn?.me && left > 0 && sec <= 5) {
    if (ui.tickSec !== sec) sfx('tick');
    ui.tickSec = sec;
  } else ui.tickSec = null;
  $('timer-fill').style.transform = `scaleX(${Math.min(1, left / total)})`;
  $('timer-text').textContent = `${Math.ceil(left / 1000)}초`;
}
setInterval(updateTimer, 250);

/** 게임 상태를 비우고 연결을 닫는다. */
function leaveGameState() {
  stopRolling();
  ui.kind = null;
  ui.model = null;
  ui.armed = null;
  ui.itemMode = null;
  ui.eraseArmed = null;
  ui.lastRollSeq = null;
  closeOverlay('result');
}

/* ---------------------------------------------------------------- 혼자 하기 */

let solo = null;
let soloResult = null;

let soloBusy = false;
let soloOpening = 0;

/** 혼자 하기 시작. 하던 게임이 있으면 이어서 한다. fresh면 처음부터. */
async function startSolo({ fresh = false, items = false } = {}) {
  leaveGameState();
  ui.kind = 'solo';
  solo = null;
  soloResult = null;
  soloBusy = true;
  show('game');
  $('sheet').replaceChildren();
  diceButtons.forEach((b) => { paintDie(b, 0); b.disabled = true; b.classList.remove('held'); });
  $('round-now').textContent = '1';
  $('roll-label').textContent = '준비하는 중';
  $('roll-btn').disabled = true;
  $('tray-hint').textContent = '';
  $('turn-label').replaceChildren();
  $('game-restart').hidden = false;

  const ticket = ++soloOpening;
  if (POGL) {
    await waitAccount();
    if (ticket !== soloOpening || ui.kind !== 'solo') return;
  }
  const { game, offlineReason } = await openSolo({ fresh, items });
  if (ticket !== soloOpening || ui.kind !== 'solo') return; // 그 사이 다른 화면으로 감
  solo = game;
  game.statKey ??= game.gameId ?? `local-${Date.now()}`;
  soloBusy = false;
  renderSolo();
  if (offlineReason) {
    track('solo_offline', { reason: offlineReason, items });
    toast(offlineReason);
  }
  $('roll-btn').focus();
}

/** 굴리기·적기처럼 서버를 거치는 동작. 기다리는 동안 다른 입력을 막는다. */
/** 굴리기·적기. 화면은 바로 바꾸고, 서버 응답이 오면 그 결과로 다시 그린다. */
async function soloAction(fn) {
  if (!solo || soloBusy) return;
  const game = solo;
  const done = fn();
  renderSolo();
  try {
    await done;
  } catch (err) {
    if (solo !== game) return;
    stopRolling();
    toast(err.message ?? '잠시 후 다시 시도해 주세요');
  }
  if (ui.kind !== 'solo' || solo !== game) return;
  renderSolo();
  // 요청이 끝났는데도 기다리는 중이면(굴리기 요청이 실제로 가지 않은 경우 등) 지금 눈으로 멈춘다.
  if (rollAnim.pending) settleRolling();
  if (soloResult && solo.done) {
    if (POGL && !currentUser() && solo.claimable) await waitAccount();
    if (solo.reward) updatePoints(solo.reward.balance);
    else if (currentUser() && solo.claimable) await claimFinishedSolo();
    showResult(true);
  }
}

/** 로그인하지 않고(또는 도중에 로그인해서) 끝낸 판의 포인트를 받는다. */
async function claimFinishedSolo() {
  if (!solo?.claimable || solo.reward) return;
  try {
    solo.reward = await claimSolo(solo.gameId);
    solo.claimable = false;
    solo.linked = true;
    solo.rankable = false;
    updatePoints(solo.reward.balance);
  } catch (err) {
    toast(err.message);
  }
}

function renderSolo() {
  if (!solo) return;
  const ready = !solo.done && !soloBusy && !solo.rolling;
  const best = bestScore();
  const m = {
    round: solo.round,
    turn: solo.done ? null : { name: '나', cls: 'c0', me: true, avatar: currentUser()?.avatar },
    deadline: null,
    dice: solo.dice,
    held: solo.held,
    rollsLeft: solo.rollsLeft,
    rollSeq: solo.rollSeq,
    canRoll: ready && solo.rollsLeft > 0,
    canHold: ready && solo.rollsLeft > 0 && solo.rollsLeft < ROLLS_PER_TURN,
    canScore: ready && solo.rollsLeft < ROLLS_PER_TURN,
    bonusRoll: !!solo.bonusRoll,
    // 아이템전: 포인트로 사기는 로그인한 상태로 시작한 판만 (서버도 같은 조건)
    items: solo.items
      ? itemState({
          mine: solo.items,
          sheet: solo.sheet,
          bought: solo.bought ?? {},
          canBuy: !solo.done && solo.linked,
          rollsLeft: solo.rollsLeft,
          myTurn: ready,
        })
      : null,
    finished: solo.done,
    previewCol: 0,
    teams: null,
    columns: [{
      name: currentUser()?.nickname ?? '나',
      pass: !!currentUser()?.pass,
      cls: 'c0',
      avatar: currentUser()?.avatar,
      status: solo.online ? (best === null ? '' : `최고 ${best}`) : '오프라인',
      scores: solo.sheet,
      upper: upperSubtotal(solo.sheet),
      bonus: bonusFor(solo.sheet),
      total: totalFor(solo.sheet),
      now: !solo.done,
      just: solo.lastScored?.category,
    }],
  };
  if (solo.lastScored) {
    const { category, score } = solo.lastScored;
    sfx(score === 0 ? 'zero' : 'pick');
    if (bonusFor(solo.sheet) > 0 && bonusFor({ ...solo.sheet, [category]: undefined }) === 0) sfx('bonus', 0.25);
  }
  renderGame(m);
  solo.lastScored = null;
}

/* ---------------------------------------------------------------- 랭킹 등록 (결과 화면) */

/** 결과 화면: 받은 포인트와 랭킹, 또는 로그인하고 받기 */
/*
 * 앱 전용: '광고 보고 포인트 2배'. 점수로 받은 포인트만 한 번 더 (승리·2등·참가 보너스는 제외).
 * kind: 'solo' | 'match', ref: 혼자 하기 게임 id 또는 같이 하기 결과의 rewardRef, base: 점수 포인트
 */
const doubled = new Map(); // `${kind}:${ref}` → 더 받은 포인트
function renderDoubleOffer(box, kind, ref, base) {
  if (!rewardedAvailable() || !currentUser() || !ref || !(base > 0)) return;
  const key = `${kind}:${ref}`;
  const row = el('div', 'double-offer');
  box.append(row);
  const paint = () => {
    row.replaceChildren();
    if (doubled.has(key)) {
      row.append(el('span', 'points-chip double-done', `+${doubled.get(key).toLocaleString()}P 더 받았어요 (2배)`));
      return;
    }
    const status = doubleStatus();
    const limit = status?.limit ?? DOUBLE_DAILY_LIMIT;
    if (status && status.left <= 0) {
      row.append(
        el('span', 'points-chip double-used', `오늘 2배 ${limit}번을 다 받았어요`),
        el('small', 'double-note', '자정(한국 시간)에 다시 채워져요'),
      );
      return;
    }
    const b = el('button', 'btn btn-reward wide');
    b.type = 'button';
    b.append(el('span', 'play', '▶'), el('span', '', `광고 보고 +${base.toLocaleString()}P 더 받기`));
    const left = status ? `오늘 ${status.left}/${limit}번 남음` : `하루 ${limit}번`;
    const note = el('small', 'double-note', `${left} · 점수 포인트 2배 · 승리·참가 보너스는 제외`);
    b.addEventListener('click', async () => {
      b.disabled = true;
      b.lastChild.textContent = '광고 불러오는 중…';
      const watched = await watchRewarded();
      track('ad_reward', { kind, watched: !!watched });
      if (!watched) {
        toast('광고를 끝까지 보면 포인트를 더 받을 수 있어요');
        paint();
        return;
      }
      try {
        const r = await doublePoints(kind, ref);
        doubled.set(key, r.points);
        haptic('medium', 40);
        // 결과창의 '보유 포인트'도 새 값으로
        if (kind === 'solo' && solo?.reward) solo.reward.balance = r.balance;
        if (!$('result').hidden) {
          showResult(false);
          return;
        }
      } catch (err) {
        if (/이미 2배/.test(err.message ?? '')) doubled.set(key, base);
        else toast(err.message ?? '잠시 후 다시 시도해 주세요');
      }
      paint();
    });
    row.append(b, note);
    prepareRewarded().catch(() => {}); // 미리 불러 두기
  };
  paint();
}

/** 포글 2배(pogl.js)가 결과창과 이어지는 곳 */
const doubleHooks = {
  toast,
  applied(kind, r) {
    // 결과창의 '보유 포인트'도 새 값으로
    if (kind === 'solo' && solo?.reward) solo.reward.balance = r.balance;
    haptic('medium', 40);
  },
  repaint() {
    if (!$('result').hidden) showResult(false);
  },
};

function renderSoloReward(box) {
  if (!solo?.online) return;
  const r = solo.reward;
  if (r) {
    const wrap = el('div', 'reward');
    wrap.append(el('span', 'points-chip', `+${r.points.toLocaleString()} 포인트`));
    const parts = [];
    if (r.week) parts.push(`이번 주 ${r.week.rank}위`);
    if (r.all) parts.push(`전체 ${r.all.rank}위`);
    const best = r.all?.best;
    wrap.append(el('small', '', `${parts.join(', ')}${best && best > solo.total ? ` · 내 최고 기록 ${best}점` : ''} · 보유 ${r.balance.toLocaleString()}P`));
    if (POGL) renderPoglDouble(wrap, 'solo', solo.gameId, r.points, doubleHooks);
    else renderDoubleOffer(wrap, 'solo', solo.gameId, r.points);
    const go = el('button', 'btn btn-secondary wide', '아바타 꾸미러 가기');
    go.type = 'button';
    go.addEventListener('click', () => {
      closeOverlay('result');
      showCloset();
    });
    wrap.append(go);
    box.append(wrap);
    return;
  }
  if (solo.claimable && loginAvailable() && !currentUser()) {
    const wrap = el('div', 'reward');
    wrap.append(el('span', 'points-chip', `+${scorePoints(solo.total).toLocaleString()} 포인트`));
    wrap.append(el('small', '', '로그인하면 이 판 포인트를 받고, 닉네임과 아바타로 랭킹에 올라가요'));
    const b = el('button', 'btn btn-primary wide', '로그인하고 포인트 받기');
    b.type = 'button';
    b.addEventListener('click', () => openLogin({
      after: async () => {
        await claimFinishedSolo();
        showResult(true);
      },
    }));
    wrap.append(b);
    box.append(wrap);
  }
}

function renderRankForm(box) {
  if (!solo?.online || solo.linked) return;
  if (solo.registered) {
    const e = solo.registered;
    const done = el('div', 'rank-done');
    done.append(el('strong', '', e.initials));
    done.append(el('span', '', `${e.rankWeek ? `이번 주 ${e.rankWeek}위, ` : ''}전체 ${e.rankAll}위로 등록했어요`));
    const b = el('button', 'btn btn-secondary wide', '랭킹 보기');
    b.type = 'button';
    b.addEventListener('click', () => showRanking('week', e.id));
    box.append(done, b);
    return;
  }
  if (!solo.rankable) return;

  const form = el('form', 'rank-form');
  form.noValidate = true;
  const label = el('label', '', '랭킹에 이니셜 남기기');
  label.htmlFor = 'initials';
  const row = el('div', 'row');
  const input = el('input');
  Object.assign(input, { id: 'initials', maxLength: 3, size: 3, value: savedInitials(), placeholder: 'ABC', autocomplete: 'off', spellcheck: false });
  input.setAttribute('autocapitalize', 'characters');
  input.setAttribute('aria-describedby', 'initials-help');
  const submit = el('button', 'btn btn-primary', '등록');
  submit.type = 'submit';
  row.append(input, submit);
  const err = el('p', 'err');
  err.setAttribute('role', 'alert');
  const help = el('small', '', '영문 3글자. 끝낸 뒤 24시간 안에 등록할 수 있어요.');
  help.id = 'initials-help';
  form.append(label, row, err, help);
  box.append(form);

  input.addEventListener('input', () => {
    input.value = input.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
    err.textContent = '';
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const initials = input.value;
    if (!/^[A-Z]{3}$/.test(initials)) {
      err.textContent = '영문 3글자를 입력해 주세요';
      input.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = '등록 중';
    try {
      solo.registered = await submitRanking(solo.gameId, initials);
      solo.rankable = false;
      showResult(false);
    } catch (e) {
      err.textContent = e.message;
      submit.disabled = false;
      submit.textContent = '등록';
    }
  });
}

/* ---------------------------------------------------------------- 랭킹 화면 */

let rankingPeriod = 'week';
let rankingFocus = null;
let rankingTicket = 0;

function showRanking(period = rankingPeriod, focusId = null) {
  leaveGameState();
  setUrlRoom(null);
  rankingFocus = focusId;
  show('ranking');
  loadRanking(period);
}

for (const tab of document.querySelectorAll('#ranking [role="tab"]')) {
  tab.addEventListener('click', () => loadRanking(tab.dataset.period));
}

const shortDate = (ms) => new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' }).format(ms);
const dayName = (ms) => new Intl.DateTimeFormat('ko-KR', { weekday: 'short', timeZone: 'Asia/Seoul' }).format(ms);

async function loadRanking(period) {
  rankingPeriod = period;
  for (const tab of document.querySelectorAll('#ranking [role="tab"]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.period === period));
  }
  const list = $('rank-list');
  const empty = $('rank-empty');
  const range = $('rank-range');
  list.replaceChildren();
  empty.hidden = false;
  empty.textContent = '불러오는 중…';
  range.textContent = period === 'all' ? '지금까지의 최고 점수 순위예요' : '';

  const ticket = ++rankingTicket;
  let data;
  try {
    data = await fetchRankings(period);
  } catch (err) {
    if (ticket !== rankingTicket) return;
    empty.textContent = `랭킹을 불러오지 못했어요. ${err.message}`;
    return;
  }
  if (ticket !== rankingTicket) return;

  if (period === 'week') {
    const end = data.weekEnd - 1;
    range.textContent = `${shortDate(data.weekStart)}(${dayName(data.weekStart)}) ~ ${shortDate(end)}(${dayName(end)})\n매주 월요일 0시에 새로 시작해요`;
  }
  if (!data.entries.length) {
    empty.textContent = period === 'week' ? '이번 주 기록이 아직 없어요. 첫 번째 기록을 남겨 보세요.' : '아직 등록된 기록이 없어요.';
    return;
  }
  empty.hidden = true;
  const mine = new Set(myRankingIds());
  for (const e of data.entries) {
    const li = el('li');
    const isMine = e.mine || mine.has(e.id);
    if (isMine) li.classList.add('mine');
    if (e.id === rankingFocus) li.classList.add('focus');
    const rk = el('span', 'rk');
    if (e.rank <= 3) rk.append(el('span', `medal m${e.rank}`, String(e.rank)));
    else rk.textContent = String(e.rank);
    let who;
    if (e.nickname) {
      who = el('span', 'who');
      who.append(miniAvatar(e.avatar), markPass(el('span', 'nick', e.nickname), e.pass));
    } else {
      who = el('span', 'ini', e.initials);
    }
    if (isMine) who.append(el('span', 'tag me', '나'));
    // 날짜 아래에 아이템전 표시 (이름 자리를 줄이지 않게)
    const dt = el('span', 'dt', shortDate(e.playedAt));
    if (e.items) {
      dt.classList.add('with-items');
      const ic = el('span', 'rank-items');
      for (const it of GAME_ITEMS) if (!it.attack) ic.append(itemIcon(it.id, 'it-dot'));
      ic.title = '아이템전 기록';
      ic.setAttribute('aria-label', '아이템전');
      dt.append(ic);
    }
    li.append(rk, who, dt, el('span', 'sc', String(e.score)));
    list.append(li);
  }
  list.querySelector('li.focus')?.scrollIntoView({ block: 'center' });
}

/* ---------------------------------------------------------------- 같이 하기: 방 만들기 / 들어가기 */

let selectedMode = '1v1';
let selectedItems = false;
for (const btn of document.querySelectorAll('.rule-opt[data-items]')) {
  btn.addEventListener('click', () => {
    selectedItems = btn.dataset.items === '1';
    for (const b of document.querySelectorAll('.rule-opt[data-items]')) b.setAttribute('aria-checked', String(b === btn));
  });
}
for (const btn of document.querySelectorAll('.mode')) {
  btn.addEventListener('click', () => {
    selectedMode = btn.dataset.mode;
    for (const b of document.querySelectorAll('.mode')) b.setAttribute('aria-checked', String(b === btn));
  });
}

function showOnline(prefillCode = '') {
  leaveGameState();
  show('online');
  $('nick').value = nickname() || currentUser()?.nickname || '';
  $('room-code').value = prefillCode;
  $('online-error').textContent = apiBase() ? '' : '같이 하기 서버가 아직 연결되지 않았어요. 혼자 하기는 바로 할 수 있어요.';
  if (!$('nick').value) $('nick').focus();
  else if (prefillCode) $('join-room').focus();
}

function readNick() {
  const name = $('nick').value.replace(/\s+/g, ' ').trim();
  if (!name) {
    $('online-error').textContent = '닉네임을 입력해 주세요';
    $('nick').focus();
    return null;
  }
  try {
    localStorage.setItem(NICK_KEY, name);
  } catch {
    // 무시
  }
  return name;
}

$('create-room').addEventListener('click', async () => {
  const name = readNick();
  if (!name) return;
  const btn = $('create-room');
  btn.disabled = true;
  $('online-error').textContent = '';
  try {
    const code = await createRoom(selectedMode, selectedItems);
    enterRoom(code, name);
  } catch (err) {
    $('online-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

function joinFromInput() {
  const name = readNick();
  if (!name) return;
  const code = $('room-code').value.trim().toUpperCase();
  if (code.length !== 4) {
    $('online-error').textContent = '방 코드 4글자를 입력해 주세요';
    $('room-code').focus();
    return;
  }
  enterRoom(code, name);
}
$('join-room').addEventListener('click', joinFromInput);
$('room-code').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') joinFromInput();
});
$('room-code').addEventListener('input', () => {
  $('room-code').value = $('room-code').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

/* ---------------------------------------------------------------- 같이 하기: 방 */

const room = { conn: null, view: null, code: null };

function enterRoom(code, name) {
  room.conn?.close();
  leaveGameState();
  ui.kind = 'online';
  room.code = code;
  room.view = null;
  ui.lastMatch = null;
  ui.lastScoredKey = null;
  ui.lastTurnKey = null;
  ui.lastItemKey = null;
  ui.resultShownFor = null;
  if (POGL) ensureAccount(); // 계정이 늦게 와도 onAccountChange가 방에 알린다
  setUrlRoom(code);
  $('lobby-code').textContent = code;
  $('lobby-title').textContent = '대기실';
  $('lobby-seats').replaceChildren();
  $('lobby-rule').hidden = true;
  $('lobby-note').textContent = '방에 들어가는 중…';
  $('start-game').hidden = true;
  $('sit-down').hidden = true;
  $('go-watch').hidden = true;
  show('lobby');

  room.conn = new RoomConnection({
    getToken: authToken,
    code,
    name,
    onState: onRoomState,
    onCheer: showCheer,
    onJeer: showJeer,
    onBalance: (points) => {
      updatePoints(points);
      cheerKey = '';
      if (ui.model) renderGame(ui.model);
    },
    onError: (message, fatal) => {
      if (fatal) {
        room.conn = null;
        showOnline(code);
        $('online-error').textContent = message;
        setUrlRoom(null);
      } else if (!$('game').hidden) {
        if (rollAnim.pending) {
          stopRolling();
          if (ui.model) renderGame(ui.model);
        }
        toast(message);
      } else {
        $('lobby-note').textContent = message;
      }
    },
    onStatus: (status) => {
      const banner = $('conn-banner');
      if (status === 'reconnecting') {
        track('ws_reconnect', { code: room.code, screen: room.view?.phase ?? null });
        banner.textContent = '연결이 끊겨서 다시 연결하는 중이에요';
        banner.hidden = false;
        // 보낸 굴리기가 서버에 닿지 못했을 수 있으니 기다리던 주사위는 멈춘다. 다시 연결되면 서버 상태로 맞춰진다.
        if (rollAnim.pending) settleRolling();
      } else {
        banner.hidden = true;
      }
    },
  });
  room.conn.connect();
  room.conn.watchResume();
}

function leaveRoom() {
  room.conn?.leave();
  room.conn = null;
  room.view = null;
  $('conn-banner').hidden = true;
  showOnline();
  setUrlRoom(null);
}

$('lobby-leave').addEventListener('click', leaveRoom);
$('start-game').addEventListener('click', () => room.conn?.send({ type: 'start' }));
$('go-watch').addEventListener('click', () => {
  if (!room.conn || room.view?.phase !== 'lobby' || room.view.spectator) return;
  ui.watchRequested = true;
  $('go-watch').disabled = true;
  room.conn.spectate();
});
$('sit-down').addEventListener('click', () => {
  if (!room.conn) return;
  ui.sitRequested = true;
  $('sit-down').disabled = true;
  room.conn.sit();
});
/* 친구 초대: 휴대폰·PC의 기본 공유 창(카카오톡, 메시지, SNS 등)을 먼저 쓰고, 없으면 자체 공유 창을 띄운다. */
function inviteLink() {
  // 앱 안 주소(capacitor://…)가 아니라 웹 주소로 초대한다. 받은 사람은 웹이나 앱 어디서든 들어올 수 있다.
  const url = new URL(inApp ? 'https://yahchoo.ohsangplay.com/' : location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', room.code);
  return url.toString();
}

$('copy-invite').addEventListener('click', async () => {
  if (POGL) {
    const ok = copyCode(room.code);
    track('invite', { how: ok ? 'copy' : 'manual' });
    if (ok) {
      $('invite-label').textContent = '복사했어요';
      clearTimeout(copyInvite.timer);
      copyInvite.timer = setTimeout(() => {
        $('invite-label').textContent = '코드 복사';
      }, 2500);
    } else {
      $('lobby-note').textContent = '복사하지 못했어요. 위의 방 코드를 직접 적어서 알려 주세요';
    }
    return;
  }
  const link = inviteLink();
  const mode = MODE_LABEL[room.view?.mode] ?? '';
  const rule = room.view?.items ? ' 아이템전' : '';
  const text = `오늘도 야추 ${mode}${rule} 한 판 같이 해요! 방 코드 ${room.code}`;
  const message = `${text}\n${link}`;
  // 링크를 글 안에 넣는다. url을 따로 주면 공유 창의 '복사'나 메모장 같은 곳에는 글만 들어가 링크가 빠진다.
  // (카카오톡·메시지는 글 속 링크도 알아보고 미리보기를 붙인다)
  // PC 웹은 공유 창 대신 바로 링크 복사 (휴대폰 웹·앱은 공유 창)
  if (!usesShareSheet()) {
    track('invite', { how: 'copy' });
    copyInvite(message);
    return;
  }
  const data = { title: '오늘도 야추', text: message };
  const shared = await share(data);
  track('invite', { how: shared === true ? 'share' : shared === 'cancel' ? 'cancel' : 'copy' });
  if (shared === true || shared === 'cancel') return; // 공유했거나 공유 창을 닫음
  // 공유 창이 없거나 실패(앱 안 브라우저 제한 등)하면 링크 복사로
  copyInvite(message);
});

/** 휴대폰·태블릿(앱 포함)인지. PC 브라우저는 공유 창 대신 링크를 복사한다. */
function usesShareSheet() {
  if (native) return true;
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  // 아이패드는 PC(맥) 주소로 보일 때가 있어 터치 지원으로 구분
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true;
  return false;
}

/** PC 웹이나 기본 공유 창이 없는 곳: 초대 문구와 링크를 복사한다. 붙여 넣으면 링크 미리보기가 붙는다. */
async function copyInvite(message) {
  const label = $('invite-label');
  let copied = false;
  try {
    await navigator.clipboard.writeText(message);
    copied = true;
  } catch {
    // 클립보드 API를 못 쓰는 앱 안 브라우저 등은 예전 방식으로
    const area = el('textarea');
    area.value = message;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.append(area);
    area.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    area.remove();
  }
  if (!copied) {
    // 그래도 안 되면 직접 복사할 수 있게 보여 준다.
    window.prompt('아래 링크를 복사해서 친구에게 보내 주세요', message.split('\n').pop());
    return;
  }
  label.textContent = '초대 링크를 복사했어요';
  clearTimeout(copyInvite.timer);
  copyInvite.timer = setTimeout(() => {
    label.textContent = '친구 초대하기';
  }, 2500);
}

function playerCls(view, seat) {
  const p = view.players[seat];
  return view.mode === '2v2' ? `t${p?.team ?? 0}` : `c${seat}`;
}

function onRoomState(view) {
  const prev = room.view;
  room.view = view;
  if (view.you < 0 && !view.spectator) return;
  if (!$('watchers').hidden) renderWatcherList();

  // 관전으로 들어왔거나 자리에 앉았을 때 알려 준다.
  if (ui.sitRequested && view.spectator) {
    toast('그 사이에 자리가 찼어요. 계속 관전할게요');
  } else if (view.spectator && ui.watchRequested) {
    toast('관전으로 빠졌어요. 빈 자리에 앉기로 다시 참가할 수 있어요');
  } else if (view.spectator && !prev?.spectator) {
    toast(view.phase === 'lobby' ? '방이 꽉 차서 관전으로 들어왔어요' : '게임이 이미 시작해서 관전으로 들어왔어요');
  } else if (!view.spectator && prev?.spectator) {
    toast('자리에 앉았어요');
  }
  ui.sitRequested = false;
  ui.watchRequested = false;

  if (view.phase === 'lobby') {
    closeOverlay('result');
    renderLobby(view);
    show('lobby');
    return;
  }

  if ($('game').hidden) {
    show('game');
    ui.lastRollSeq = null;
  }
  if (ui.lastMatch !== view.match) {
    ui.lastMatch = view.match;
    ui.lastRollSeq = null;
    ui.armed = null;
    closeOverlay('result');
  }

  const g = view.game;
  const nameOf = (seat) => view.players[seat]?.name ?? '';

  // 다른 사람이 적은 점수, 시간 초과 알림
  let justScored = null;
  if (g.lastScored) {
    const key = `${view.match}:${g.lastScored.seat}:${g.lastScored.category}:${g.lastScored.n ?? ''}`;
    if (key !== ui.lastScoredKey) {
      const first = ui.lastScoredKey === null && prev === null;
      if (!first) justScored = g.lastScored;
      ui.lastScoredKey = key;
      const { seat, category, score, auto, scratch } = g.lastScored;
      const what = `${CATEGORY_INFO[category].name} ${score}점`;
      if (!first) {
        sfx(score === 0 ? 'zero' : 'pick');
        const sh = g.sheets.find((x) => x.seat === seat)?.scores;
        if (seat === view.you && sh && bonusFor(sh) > 0 && bonusFor({ ...sh, [category]: undefined }) === 0) sfx('bonus', 0.25);
        if (seat === view.you && scratch) toast(`시간 안에 굴리지 않아 ${CATEGORY_INFO[category].name}에 0점을 적었어요`);
        else if (seat === view.you && auto) toast(`시간이 지나 ${what}을 대신 적었어요`);
        else if (seat !== view.you) toast(`${nameOf(seat)}: ${what}${scratch ? ' (안 굴리고 시간 초과)' : auto ? ' (시간 초과)' : ''}`);
      }
    }
  }

  // 아이템 쓴 것 알림
  let flipped = null;
  if (g.lastItem) {
    const key = `${view.match}:${g.lastItem.n}`;
    if (key !== ui.lastItemKey) {
      const first = ui.lastItemKey === null && prev === null;
      ui.lastItemKey = key;
      if (!first) {
        const { seat, item, category, index, from, to, bought } = g.lastItem;
        const mine = seat === view.you;
        const who = mine ? '' : `${nameOf(seat)}: `;
        // 공격은 연출(playAttack) 안에서 소리를 낸다
        if (bought && mine) sfx('coin');
        else if (item !== 'attack') sfx(item);
        if (bought) toast(mine ? `${GAME_ITEM[item].full}를 샀어요 (-${itemBuyCost(item)}P)` : `${who}포인트로 ${GAME_ITEM[item].full}를 한 번 더 샀어요`);
        else if (item === 'attack') playAttack(view, g.lastItem);
        else if (item === 'reroll') toast(mine ? '한 번 더 굴릴 수 있어요' : `${who}한 번 더 굴리기!`);
        else if (item === 'erase') toast(mine ? `${CATEGORY_INFO[category].name} 칸을 지웠어요. 나중에 다시 채울 수 있어요` : `${who}칸 지우기로 ${CATEGORY_INFO[category].name} 칸을 지웠어요`);
        else if (item === 'flip') {
          toast(`${who}주사위 뒤집기 ${from} → ${to}`);
          flipped = index;
        }
        haptic?.('light');
      }
    }
  }

  // 차례가 바뀌면 고른 칸을 풀어 둔다
  const turnSheetNow = g.sheets.find((s) => s.seat === g.turn);
  const turnKey = `${view.match}:${g.turn}:${turnSheetNow ? filledCount(turnSheetNow.scores) : ''}`;
  if (turnKey !== ui.lastTurnKey) {
    if (ui.lastTurnKey !== null && view.phase === 'playing' && g.turn === view.you && !view.spectator) sfx('myturn');
    ui.lastTurnKey = turnKey;
    ui.armed = null;
    ui.itemMode = null;
    ui.eraseArmed = null;
  }
  if (ui.armed && g.rollSeq !== ui.model?.rollSeq) ui.armed = null;
  if (flipped !== null) ui.armed = null;

  const finished = view.phase === 'finished';
  const myTurn = !finished && g.turn === view.you;

  // 열 순서: 2:2는 팀끼리 묶고, 그 외는 차례 순서
  let order = [...g.order];
  if (view.mode === '2v2') {
    order.sort((a, b) => (view.players[a].team - view.players[b].team) || (g.order.indexOf(a) - g.order.indexOf(b)));
  }
  const sheetOf = (seat) => g.sheets.find((s) => s.seat === seat);

  const columns = order.map((seat, i) => {
    const p = view.players[seat];
    const s = sheetOf(seat);
    let status = '';
    if (p.left) status = '기권';
    else if (!p.connected) status = '연결 끊김';
    else if (seat === view.you) status = '나';
    return {
      seat,
      team: p.team,
      name: p.name,
      pass: !!p.pass,
      cls: playerCls(view, seat),
      avatar: p.avatar,
      status,
      scores: s.scores,
      upper: s.upper,
      bonus: s.bonus,
      total: s.total,
      now: !finished && seat === g.turn,
      items: g.items ? g.items.find((it) => it.seat === seat) ?? null : null,
      just: justScored && justScored.seat === seat ? justScored.category : null,
      teamStart: view.mode === '2v2' && i > 0 && p.team !== view.players[order[i - 1]].team,
    };
  });

  let teams = null;
  if (view.mode === '2v2') {
    teams = [0, 1].map((team) => ({
      team,
      span: order.filter((seat) => view.players[seat].team === team).length,
      total: order.filter((seat) => view.players[seat].team === team).reduce((a, seat) => a + sheetOf(seat).total, 0),
    }));
  }

  const turnSheet = sheetOf(g.turn);
  const m = {
    // 지금 차례인 사람이 몇 번째 턴인지. 칸 지우기를 쓴 만큼 더한다 (지운 칸은 비어 있으니).
    round: finished ? 12 : (turnSheet ? filledCount(turnSheet.scores) : 0) + erasesUsed(g, g.turn) + 1,
    turn: finished ? null : { name: nameOf(g.turn), cls: playerCls(view, g.turn), me: myTurn, avatar: view.players[g.turn]?.avatar, pass: !!view.players[g.turn]?.pass },
    deadline: finished ? null : g.turnDeadline,
    turnMs: view.players[g.turn]?.connected === false ? 10_000 : 60_000,
    now: () => room.conn?.now() ?? Date.now(),
    dice: g.dice,
    // 내가 방금 누른 고정은 서버 답을 기다리지 않고 그대로 보여 준다 (같은 판·차례·굴림 안에서만).
    held: ui.heldLocal?.key === `${view.match}:${g.turn}:${g.rollSeq}` ? [...ui.heldLocal.held] : g.held,
    heldKey: `${view.match}:${g.turn}:${g.rollSeq}`,
    rollsLeft: g.rollsLeft,
    rollSeq: g.rollSeq,
    canRoll: myTurn && g.rollsLeft > 0,
    canHold: myTurn && g.rollsLeft > 0 && g.rollsLeft < ROLLS_PER_TURN,
    canScore: myTurn && g.rollsLeft < ROLLS_PER_TURN,
    bonusRoll: !!g.bonusRoll,
    items: itemModel(view, g, myTurn),
    finished,
    previewCol: myTurn ? order.indexOf(view.you) : null,
    teams,
    columns,
    waitingText: finished ? '' : `${nameOf(g.turn)}님이 굴리는 중이에요`,
    watching: !!view.spectator,
    watchers: view.watchers ?? 0,
    // 관전자 응원 버튼: 2:2는 팀, 그 외는 남아 있는 사람
    cheers: view.spectator
      ? view.mode === '2v2'
        ? [0, 1].map((team) => ({ target: team, name: TEAM_NAME[team], cls: `t${team}` }))
        : g.order.filter((seat) => !view.players[seat]?.left).map((seat) => ({ target: seat, name: nameOf(seat), cls: playerCls(view, seat) }))
      : null,
  };
  if (ui.itemMode && !m.items?.can[ui.itemMode]) {
    ui.itemMode = null;
    ui.eraseArmed = null;
  }
  renderGame(m);
  if (flipped !== null) {
    const b = diceButtons[flipped];
    b.classList.remove('flipped');
    void b.offsetWidth;
    b.classList.add('flipped');
  }

  if (finished && ui.resultShownFor !== view.match) {
    ui.resultShownFor = view.match;
    showResult(true);
  } else if (finished && !$('result').hidden) {
    showResult(true); // 방장이 바뀌는 등 내용이 바뀌었을 수 있다
  }
}

/** 아이템전: 이 자리가 칸 지우기를 몇 번 썼는지 (기본 1개 + 산 것 - 남은 것) */
function erasesUsed(g, seat) {
  const it = g.items?.find((x) => x.seat === seat);
  if (!it) return 0;
  return Math.max(0, 1 + (it.bought?.erase ?? 0) - it.erase);
}

/** 아이템전: 내 아이템과 지금 쓸 수 있는지. 관전자나 기본전이면 null. */
function itemModel(view, g, myTurn) {
  if (!view.items || !g.items || view.spectator) return null;
  const mine = g.items.find((it) => it.seat === view.you) ?? { reroll: 0, erase: 0, flip: 0 };
  const sheet = g.sheets.find((s) => s.seat === view.you)?.scores ?? {};
  const bought = g.items.find((it) => it.seat === view.you)?.bought ?? {};
  const canBuy = view.phase === 'playing' && filledCount(sheet) < CATEGORIES.length && !view.players[view.you]?.left;
  // 공격할 수 있는 상대: 나·같은 팀·기권한 사람 제외
  const meP = view.players[view.you];
  const targets = g.sheets
    .map((s) => s.seat)
    .filter((seat) => {
      const p = view.players[seat];
      return seat !== view.you && p && !p.left && (p.team === null || p.team === undefined || p.team !== meP?.team);
    })
    .map((seat) => ({ seat, name: view.players[seat].name, avatar: view.players[seat].avatar }));
  return { ...itemState({ mine, sheet, bought, canBuy, rollsLeft: g.rollsLeft, myTurn, hasTarget: targets.length > 0 }), targets };
}

/** 아이템 버튼 상태 (같이 하기·혼자 하기 공통) */
function itemState({ mine, sheet, bought, canBuy, rollsLeft, myTurn, hasTarget = false }) {
  const rolled = rollsLeft < ROLLS_PER_TURN;
  const why = {};
  const can = {};
  const check = (id, ok, reason) => {
    can[id] = myTurn && mine[id] > 0 && ok;
    if (!can[id]) why[id] = !myTurn ? '내 차례에 쓸 수 있어요' : mine[id] <= 0 ? '이미 쓴 아이템이에요' : reason;
  };
  check('reroll', rolled && rollsLeft === 0, '세 번 다 굴린 뒤에 쓸 수 있어요');
  check('flip', rolled, '주사위를 굴린 뒤에 쓸 수 있어요');
  check('erase', filledCount(sheet) > 0, '아직 적은 칸이 없어요');
  if ('attack' in mine) check('attack', hasTarget, '공격할 상대가 없어요');
  return { mine, can, why, myTurn, bought, canBuy };
}

function renderLobbyRule(view) {
  const box = $('lobby-rule');
  box.hidden = false;
  box.replaceChildren();
  const isHost = !view.spectator && view.host === view.you;
  const head = el('div', 'lr-head');
  head.append(el('span', 'lr-label', '규칙'));
  if (isHost) {
    const seg = el('div', 'seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', '규칙');
    for (const [on, label] of [[false, '기본전'], [true, '아이템전']]) {
      const b = el('button', '', label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(!!view.items === on));
      b.addEventListener('click', () => {
        if (!!room.view?.items !== on) room.conn?.send({ type: 'items', on });
      });
      seg.append(b);
    }
    head.append(seg);
  } else {
    head.append(el('strong', 'lr-value', view.items ? '아이템전' : '기본전'));
  }
  box.append(head);
  if (view.items) {
    const list = el('ul', 'lr-items');
    for (const it of GAME_ITEMS) {
      const li = el('li', it.attack ? 'atk' : '');
      li.append(itemIcon(it.id), el('b', '', it.full), el('span', '', it.desc));
      list.append(li);
    }
    box.append(list, el('p', 'lr-note', '시작할 때 종류별로 1개씩 받아서 내 차례에 써요'));
  } else {
    box.append(el('p', 'lr-note', isHost ? '아이템전으로 바꾸면 아이템 3개를 쓸 수 있어요' : '원래 야추 규칙으로 해요'));
  }
}

function renderLobby(view) {
  renderLobbyRule(view);
  $('lobby-title').textContent = `${MODE_LABEL[view.mode]}${view.items ? ' 아이템전' : ''} 대기실`;
  $('lobby-code').textContent = view.code;
  const box = $('lobby-seats');
  box.replaceChildren();
  const watching = !!view.spectator;
  const isHost = !watching && view.host === view.you;

  const seatEl = (seat) => {
    const p = view.players[seat];
    const row = el('div', 'seat');
    row.append(pennant(playerCls(view, seat)));
    if (p.avatar) row.append(miniAvatar(p.avatar));
    row.append(markPass(el('span', 'name', p.name), p.pass));
    if (seat === view.you) row.append(el('span', 'tag me', '나'));
    if (seat === view.host) row.append(el('span', 'tag', '방장'));
    if (!p.connected) row.append(el('span', 'tag', '연결 끊김'));
    return row;
  };
  const emptyEl = () => {
    const row = el('div', 'seat empty');
    row.append(pennant(''), el('span', 'name', '빈 자리'));
    return row;
  };

  if (view.mode === '2v2') {
    box.className = 'seats teams';
    for (const team of [0, 1]) {
      const col = el('div', 'team-col');
      const h = el('h3');
      h.append(pennant(`t${team}`), el('span', '', TEAM_NAME[team]));
      col.append(h);
      const members = view.players.filter((p) => p.team === team);
      for (const p of members) col.append(seatEl(p.seat));
      for (let i = members.length; i < 2; i++) col.append(emptyEl());
      const mine = view.players[view.you]?.team === team;
      if (!watching && !mine && members.length < 2) {
        const b = el('button', 'btn btn-ghost', '이 팀으로');
        b.type = 'button';
        b.addEventListener('click', () => room.conn?.send({ type: 'team', team }));
        col.append(b);
      }
      box.append(col);
    }
  } else {
    box.className = 'seats';
    for (const p of view.players) box.append(seatEl(p.seat));
    for (let i = view.players.length; i < view.seats; i++) box.append(emptyEl());
  }

  const missing = view.seats - view.players.length;
  const balanced = view.mode !== '2v2' || [0, 1].every((t) => view.players.filter((p) => p.team === t).length === 2);
  let note;
  if (missing > 0) note = `${missing}명 더 들어오면 시작할 수 있어요. ${POGL ? '친구에게 방 코드를 알려 주세요.' : "'친구 초대하기'로 초대해 주세요."}`;
  else if (!balanced) note = '팀마다 두 명씩 맞춰 주세요';
  else if (isHost) note = '모두 모였어요. 시작해 볼까요?';
  else note = '모두 모였어요. 방장이 시작하면 게임이 시작돼요.';
  if (watching) note = missing > 0 ? `관전 중이에요. 빈 자리가 ${missing}개 있어서 앉을 수 있어요.` : '관전 중이에요. 게임이 시작되면 점수판을 같이 볼 수 있어요.';
  $('lobby-note').textContent = note;
  renderLobbyWatchers(view);

  const start = $('start-game');
  start.hidden = !isHost;
  start.disabled = missing > 0 || !balanced;
  const sit = $('sit-down');
  sit.hidden = !(watching && view.open);
  sit.disabled = false;
  const goWatch = $('go-watch');
  goWatch.hidden = watching;
  goWatch.disabled = false;
}

/* ---------------------------------------------------------------- 관전자 목록 */

function watcherChip(w) {
  const chip = el('span', `watcher${w.me ? ' me' : ''}`);
  if (w.avatar) chip.append(miniAvatar(w.avatar, 22));
  else chip.append(el('span', 'watcher-eye', ''));
  chip.append(markPass(el('span', 'nm', w.name), w.pass));
  if (w.me) chip.append(el('span', 'tag me', '나'));
  return chip;
}

/** 대기실: 자리 목록 아래에 관전자 이름을 바로 보여 준다. */
function renderLobbyWatchers(view) {
  const box = $('lobby-watchers');
  const list = view.watcherList ?? [];
  box.hidden = list.length === 0;
  box.replaceChildren();
  if (!list.length) return;
  box.append(el('h3', '', `관전 ${list.length}명`));
  const chips = el('div', 'watcher-chips');
  for (const w of list) chips.append(watcherChip(w));
  box.append(chips);
}

/** 게임 중: '관전 N'을 누르면 뜨는 목록. 열려 있는 동안 들어오고 나가는 것도 바로 반영된다. */
function renderWatcherList() {
  const list = room.view?.watcherList ?? [];
  $('watchers-title').textContent = `관전 ${list.length}명`;
  const ul = $('watcher-list');
  ul.replaceChildren();
  if (!list.length) {
    ul.append(el('li', 'empty', '지금은 관전하는 사람이 없어요'));
    return;
  }
  for (const w of list) {
    const li = el('li');
    li.append(watcherChip(w));
    ul.append(li);
  }
}

/* ---------------------------------------------------------------- 결과 */

function showResult(open) {
  const title = $('result-title');
  const sub = $('result-sub');
  const list = $('standings');
  const actions = $('result-actions');
  list.replaceChildren();
  actions.replaceChildren();
  const actionBtn = (text, cls, fn) => {
    const b = el('button', `btn ${cls}`, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    actions.append(b);
    return b;
  };
  const viewSheet = () => closeOverlay('result');
  const extra = $('result-extra');
  extra.replaceChildren();

  if (ui.kind === 'solo') {
    const total = solo.total;
    const best = bestScore();
    title.textContent = '끝!';
    if (open && solo.done) {
      const key = `solo:${solo.statKey}`;
      onGameFinished(key, { win: !!soloResult?.newBest, record: () => recordSolo(key, solo.sheet, { items: !!solo.items }), attendOk: solo.online });
    }
    sub.replaceChildren(
      el('div', 'big-score', `${total}`),
      el('div', '', soloResult?.newBest ? '새 최고 기록이에요' : `최고 기록 ${best ?? total}점`),
    );
    $('result-note').textContent = solo.online ? '' : '오프라인으로 한 판이라 랭킹에 올릴 수 없어요';
    renderSoloReward(extra);
    renderRankForm(extra);
    actionBtn('점수판 보기', 'btn-ghost', viewSheet);
    actionBtn('한 판 더', 'btn-primary', () => {
      closeOverlay('result');
      startSolo({ fresh: true, items: !!solo?.items || lastSoloItems() });
    });
    if (open) {
      openOverlay('result');
      if (POGL) actions.querySelector('.btn-primary')?.focus();
      $('initials')?.focus();
    }
    return;
  }

  const view = room.view;
  if (!view?.game?.standings) return;
  const { players, teams } = view.game.standings;
  const me = view.you;
  const nameOf = (seat) => view.players[seat]?.name ?? '';
  const forfeit = view.game.endReason === 'forfeit';

  const row = (rank, cls, name, note, total, first, avatar, pass = false) => {
    const li = el('li', first ? 'first' : '');
    const nm = markPass(el('span', 'nm', name), pass);
    if (note) nm.append(el('small', '', note));
    li.append(el('span', 'rk', `${rank}`), avatar ? miniAvatar(avatar) : pennant(cls), nm, el('span', 'sc', String(total)));
    list.append(li);
  };

  if (teams) {
    const myTeam = view.players[me]?.team;
    const top = teams.filter((t) => t.rank === 1);
    if (top.length > 1) title.textContent = '무승부';
    else if (top[0].team === myTeam) title.textContent = '우리 팀 승리!';
    else title.textContent = `${TEAM_NAME[top[0].team]} 승리`;
    sub.textContent = forfeit ? '한 사람이 나가서 그 팀의 기권패로 끝났어요' : '두 사람 점수를 더한 팀 총점이에요';
    for (const t of teams) {
      const names = t.seats.map(nameOf).join(', ');
      row(t.rank, `t${t.team}`, TEAM_NAME[t.team], `${names}${t.left ? ' · 기권' : ''}`, t.total, t.rank === 1 && top.length === 1);
      if (POGL && t.seats.some((seat) => view.players[seat]?.pass)) {
        // 팀 줄은 이름이 둘: 이름마다 별을 붙인다
        const small = list.lastChild.querySelector('small');
        small.classList.add('pass-names');
        small.replaceChildren(...t.seats.map((seat, i) => {
          const one = markPass(el('span', 'pass-one', `${nameOf(seat)}${i < t.seats.length - 1 ? ',' : ''}`), view.players[seat]?.pass);
          return one;
        }));
        if (t.left) small.append(el('span', 'pass-left', '· 기권'));
      }
    }
  } else {
    const top = players.filter((p) => p.rank === 1);
    if (top.length > 1) title.textContent = top.some((p) => p.seat === me) ? '공동 1등!' : '공동 1등';
    else if (top[0].seat === me) title.textContent = '이겼어요!';
    else title.textContent = `${nameOf(top[0].seat)} 승리`;
    sub.textContent = forfeit ? '상대가 나가서 끝났어요' : '';
    for (const p of players) {
      const note = [p.seat === me ? '나' : '', p.left ? '기권' : ''].filter(Boolean).join(' · ');
      row(p.rank, playerCls(view, p.seat), nameOf(p.seat), note, p.total, p.rank === 1 && top.length === 1, view.players[p.seat]?.avatar, view.players[p.seat]?.pass);
    }
  }

  if (open && !view.spectator) {
    const key = `match:${room.code}:${view.match}`;
    const mySheet = view.game.sheets.find((x) => x.seat === me)?.scores ?? {};
    const myRank = teams ? teams.find((t) => t.seats.includes(me))?.rank : players.find((p) => p.seat === me)?.rank;
    const firsts = teams ? teams.filter((t) => t.rank === 1).length : players.filter((p) => p.rank === 1).length;
    onGameFinished(key, { win: myRank === 1, record: () => recordMatch(key, mySheet, { mode: view.mode, first: myRank === 1 && firsts === 1 }), attendOk: true });
  } else if (open) {
    onGameFinished(`watch:${room.code}:${view.match}`, { win: false });
  }

  const myReward = view.spectator ? undefined : view.game.rewards?.[me];
  if (myReward !== undefined) {
    const wrap = el('div', 'reward');
    wrap.append(el('span', 'points-chip', `+${myReward.toLocaleString()} 포인트`));
    const myTotal = players.find((p) => p.seat === me)?.total ?? 0;
    const base = scorePoints(myTotal);
    const bonus = myReward - base;
    const myRank = teams ? teams.find((t) => t.seats.includes(me))?.rank : players.find((p) => p.seat === me)?.rank;
    const bonusName = myRank === 1 ? '승리 보너스' : view.mode === '1v1v1' && myRank === 2 ? '2등 보너스' : '참가 보너스';
    wrap.append(el('small', '', bonus > 0 ? `점수 ${myTotal}점 ${base}P · ${bonusName} ${bonus}P` : `점수 ${myTotal}점 ${base}P`));
    if (POGL) renderPoglDouble(wrap, 'match', view.game.rewardRef, Math.min(base, myReward), doubleHooks);
    else renderDoubleOffer(wrap, 'match', view.game.rewardRef, Math.min(base, myReward));
    extra.append(wrap);
    refreshMe();
  } else if (!view.spectator && view.game.rewards && !currentUser() && loginAvailable()) {
    const wrap = el('div', 'reward');
    wrap.append(el('small', '', '로그인하면 다음 판부터 포인트를 받아 아바타를 꾸밀 수 있어요'));
    extra.append(wrap);
  }

  actionBtn('점수판 보기', 'btn-ghost', viewSheet);
  if (view.spectator) {
    actionBtn('나가기', 'btn-secondary', leaveRoom);
    $('result-note').textContent = '관전 중이에요. 방장이 다시 하기를 누르면 대기실에서 빈 자리에 앉을 수 있어요';
  } else if (view.host === me) {
    actionBtn('다시 하기', 'btn-primary', () => room.conn?.send({ type: 'rematch' }));
    $('result-note').textContent = '';
  } else {
    actionBtn('나가기', 'btn-secondary', leaveRoom);
    $('result-note').textContent = '방장이 다시 하기를 누르면 같은 방에서 한 판 더 해요';
  }
  if (open) {
    openOverlay('result');
    if (POGL) actions.querySelector('.btn:not(.btn-ghost)')?.focus();
  }
}

/* ---------------------------------------------------------------- 판이 끝났을 때: 효과음, 내 기록, 출석 */

const finishedKeys = new Set();
/** 판마다 한 번만. win이면 1등·최고 기록 소리 */
function onGameFinished(key, { win, record = null, attendOk = false }) {
  if (finishedKeys.has(key)) return;
  finishedKeys.add(key);
  sfx(win ? 'win' : 'end', 0.15);
  try {
    record?.();
  } catch {
    // 기록 실패는 게임에 영향 없음
  }
  if (attendOk && currentUser()) checkAttend();
}

let attendBusy = false;
/** 출석 포인트 받기 (오늘 첫 판을 끝냈을 때). 같이 하기는 포인트가 조금 늦게 들어가서 한 번 더 확인한다. */
async function checkAttend(retry = true) {
  if (attendStatus()?.today || attendBusy) return;
  attendBusy = true;
  let again = false;
  try {
    const r = await attend();
    if (r.granted) {
      const text = r.bonus ? `출석 ${r.streak}일째! +${r.points}P (7일 연속 보너스 포함)` : `출석 ${r.streak}일째 +${r.points}P`;
      sfx('coin', 0.9);
      toast(text);
      if (ui.kind === 'solo' && solo?.reward) solo.reward.balance = r.balance; // 결과창의 '보유 포인트'도 맞춘다
      if (!$('result').hidden) {
        showResult(false);
        $('result-extra').prepend(el('div', 'attend-chip', text));
      }
      renderHomeCard();
    } else if (r.need === 'play' && retry) again = true;
  } catch {
    // 다음 판에 다시
  } finally {
    attendBusy = false;
  }
  if (again) setTimeout(() => checkAttend(false), 2500);
}

/* ---------------------------------------------------------------- 내 기록 */

function showStats() {
  show('stats');
  const box = $('stats-body');
  box.replaceChildren();
  const st = loadStats();
  const o = st.solo;
  const best = Math.max(o.best ?? 0, bestScore() ?? 0) || null;

  // 출석 (로그인한 사람)
  const at = currentUser() ? attendStatus() : null;
  if (at) box.append(attendStrip(at));

  if (o.n === 0 && st.match.n === 0) {
    const emp = el('div', 'stats-empty');
    emp.append(
      el('p', '', best === null ? '아직 기록이 없어요. 한 판 끝내면 여기에 쌓여요.' : `혼자 하기 최고 기록은 ${best}점이에요. 이제부터 끝낸 판이 여기에 쌓여요.`),
    );
    const go = el('button', 'btn btn-primary wide', '혼자 하기');
    go.type = 'button';
    go.addEventListener('click', () => (hasSoloInProgress() ? startSolo() : pickSolo()));
    emp.append(go);
    box.append(emp);
    box.append(el('p', 'stats-note', '기록은 이 기기에 저장돼요.'));
    return;
  }

  // 혼자 하기 큰 숫자
  const sec = (title) => {
    const s = el('section', 'stats-sec');
    s.append(el('h3', '', title));
    box.append(s);
    return s;
  };
  const solo1 = sec('혼자 하기');
  const big = el('div', 'stats-big');
  const fig = (label, value, cls = '') => {
    const d = el('div', `fig ${cls}`);
    d.append(el('b', '', value), el('span', '', label));
    return d;
  };
  const avg = o.n ? Math.round(o.sum / o.n) : null;
  big.append(fig('끝낸 판', `${o.n}`), fig('최고 점수', best === null ? '-' : `${best}`, 'hl'), fig('평균 점수', avg === null ? '-' : `${avg}`));
  solo1.append(big);

  // 최근 점수 막대
  if (o.recent.length) {
    const max = Math.max(...o.recent.map((r) => r.s), best ?? 0, 1);
    const chart = el('div', 'recent');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `최근 ${o.recent.length}판 점수: ${o.recent.map((r) => r.s).join(', ')}`);
    for (const r of o.recent) {
      const bar = el('span', `bar${r.s === best ? ' best' : ''}${r.i ? ' items' : ''}`);
      bar.style.height = `${Math.max(4, Math.round((r.s / max) * 100))}%`;
      bar.title = `${r.s}점`;
      chart.append(bar);
    }
    const cap = el('div', 'recent-cap');
    const key = el('span', 'key');
    key.append(el('i', 'k-best'), '최고 ', el('i', 'k-items'), '아이템전');
    cap.append(el('span', '', `최근 ${o.recent.length}판`), key, el('span', '', `마지막 ${o.recent[o.recent.length - 1].s}점`));
    solo1.append(chart, cap);
  }

  const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '-');
  const small = el('div', 'stats-small');
  small.append(
    fig('야추 나온 판', `${o.yacht}번`),
    fig('상단 보너스', pct(o.bonus, o.n)),
    fig('아이템전', `${o.items}판`),
  );
  solo1.append(small);

  // 칸별 평균
  if (o.n) {
    const cats = sec('칸별 평균 점수');
    const list = el('div', 'cat-avg');
    for (const cat of CATEGORIES) {
      const c = o.cats[cat];
      const a = c && c[1] ? c[0] / c[1] : 0;
      const row = el('div', `ca${cat === 'choice' ? ' lower-start' : ''}`);
      const track = el('span', 'track');
      const fill = el('span', 'fill');
      fill.style.width = `${Math.min(100, (a / CATEGORY_MAX[cat]) * 100)}%`;
      track.append(fill);
      row.append(el('span', 'nm', CATEGORY_INFO[cat].name), track, el('span', 'v', !c ? '-' : a === 0 ? '0' : a >= 10 ? a.toFixed(0) : a.toFixed(1)));
      if (c && c[2]) row.title = `0점 ${c[2]}번`;
      list.append(row);
    }
    cats.append(list);
  }

  // 같이 하기
  const m = st.match;
  const mt = sec('같이 하기');
  if (m.n === 0) mt.append(el('p', 'stats-none', '아직 같이 하기 기록이 없어요. 친구를 초대해 한 판 해 보세요.'));
  else {
    const mbig = el('div', 'stats-small');
    mbig.append(fig('한 판', `${m.n}`), fig('1등', `${m.first}번`, 'hl'), fig('1등 비율', pct(m.first, m.n)));
    mt.append(mbig);
  }
  const modes = Object.entries(m.modes);
  if (modes.length) {
    const ml = el('div', 'mode-list');
    for (const [mode, [n, f]] of modes) ml.append(el('span', '', `${MODE_LABEL[mode] ?? mode} ${n}판 · 1등 ${f}`));
    mt.append(ml);
  }
  box.append(el('p', 'stats-note', '기록은 이 기기에 저장돼요. 같이 하기 1등은 공동 1등을 빼고 세요.'));
}

/** 출석 줄: 7칸 동그라미 + 안내 */
function attendStrip(at) {
  const wrap = el('div', 'attend');
  const n = at.streak % 7 === 0 && at.streak > 0 ? 7 : at.streak % 7;
  const dots = el('span', 'dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 1; i <= 7; i++) dots.append(el('i', `${i <= n ? 'on' : ''}${i === 7 ? ' seven' : ''}`));
  const pts = at.points ?? 10;
  const text = at.today
    ? `출석 ${at.streak}일째 · 오늘 받았어요`
    : at.streak > 0
      ? `출석 ${at.streak}일째 · 오늘 한 판 끝내면 +${pts}P`
      : `오늘 한 판 끝내면 출석 +${pts}P`;
  const info = el('span', 'tx');
  info.append(el('b', '', text), el('small', '', `7일 연속이면 +${at.weekBonus ?? 50}P 더`));
  wrap.append(dots, info);
  return wrap;
}

/* ---------------------------------------------------------------- 설정 */

function openSettings() {
  $('set-sound').checked = soundOn();
  $('set-vol').value = String(getVolume());
  $('set-vol-row').classList.toggle('off', !soundOn());
  $('set-tap').checked = tapSoundOn();
  $('set-haptic').checked = hapticOn();
  $('set-winter').checked = winterOn();
  if (POGL) $('set-snow').checked = winterOn() && snowMotionOn();
  openOverlay('settings');
}
$('set-sound').addEventListener('change', (e) => {
  setSound(e.target.checked);
  $('set-vol-row').classList.toggle('off', !e.target.checked);
  if (e.target.checked) sfx('pick');
});
$('set-vol').addEventListener('change', (e) => {
  setVolume(e.target.value);
  sfx('pick');
});
$('set-tap').addEventListener('change', (e) => {
  setTapSound(e.target.checked);
  tap();
});
$('set-winter').addEventListener('change', (e) => {
  setWinter(e.target.checked);
  if (POGL) $('set-snow').checked = e.target.checked && snowMotionOn();
});
$('set-haptic').addEventListener('change', (e) => {
  setHaptic(e.target.checked);
  if (e.target.checked) haptic('medium', 40);
});

// 버튼 누름 소리 (설정에서 켰을 때만). 굴리기·주사위·점수 칸은 따로 소리가 있다.
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || b.disabled || b.closest('#dice, #sheet') || b.id === 'roll-btn') return;
  tap();
}, true);

/* ---------------------------------------------------------------- 계정: 상단 버튼, 로그인, 닉네임 */

function miniAvatar(avatar, size = 34) {
  const box = el('span', 'mini-av');
  box.style.width = box.style.height = `${size}px`;
  box.innerHTML = renderAvatar(avatar, { size, round: true });
  return box;
}

/** 홈: 로그인했으면 내 아바타 카드 */
function renderHomeCard() {
  const box = $('home-card');
  const me = currentUser();
  box.replaceChildren();
  box.hidden = !me || (!POGL && !loginAvailable());
  if (box.hidden) return;
  const card = el('button', 'home-card');
  card.type = 'button';
  card.addEventListener('click', showCloset);
  const art = el('span', 'home-card-av');
  art.innerHTML = renderAvatar(me.avatar, { size: 76, title: `${me.nickname}의 아바타` });
  const info = el('span', 'home-card-info');
  info.append(markPass(el('strong', '', me.nickname), me.pass), el('span', 'points-chip', `${me.points.toLocaleString()}P`));
  card.append(art, info, el('span', 'home-card-go', '꾸미기'));
  box.append(card);
  const at = attendStatus();
  if (at) box.append(attendStrip(at));
}

function renderAccountBar() {
  const bar = $('account-bar');
  bar.replaceChildren();
  const gear = el('button', 'icon-btn gear');
  gear.type = 'button';
  gear.setAttribute('aria-label', '설정');
  gear.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3L5.5 5.5"/></svg>';
  gear.addEventListener('click', openSettings);
  bar.append(gear);
  const me = currentUser();
  if (POGL ? !me : !loginAvailable()) return;
  const b = el('button', 'account-btn');
  b.type = 'button';
  if (me) {
    const av = el('span', 'av');
    av.innerHTML = renderAvatar(me.avatar, { size: 32, round: true });
    b.append(av, markPass(el('span', 'nm', me.nickname), me.pass), el('span', 'points-chip', `${me.points.toLocaleString()}P`));
    b.setAttribute('aria-label', `내 아바타: ${me.nickname}${POGL && me.pass ? ', 2배 패스' : ''}, ${me.points}포인트`);
    b.addEventListener('click', showCloset);
  } else {
    b.classList.add('login');
    b.textContent = '로그인하고 아바타 꾸미기';
    b.addEventListener('click', () => openLogin({ after: showCloset }));
  }
  bar.append(b);
}

let loginAfter = null;

/** 로그인 창. 로그인하면(처음이면 닉네임을 정한 뒤) after()를 부른다. */
function openLogin({ after = null } = {}) {
  if (POGL) return; // 포글에는 로그인 화면이 없다
  loginAfter = after;
  $('login-error').textContent = '';
  const samples = [
    { animal: 'cat', hat: 'captain', bg: 'sea' },
    { animal: 'woman', outfit: 'sailor', bg: 'navy' },
    { animal: 'parrot', hat: 'crown', face: 'sunglasses', bg: 'gold' },
  ];
  $('login-avatars').replaceChildren(...samples.map((a) => miniAvatar(a, 56)));
  $('dev-login').hidden = !(isLocalDev() && !GOOGLE_CLIENT_ID);
  $('apple-login').hidden = !appleLoginAvailable();
  $('google-native-login').hidden = !googleNativeAvailable();
  openOverlay('login');
  mountGoogleButton($('google-btn'), {
    onDone: loginDone,
    onError: (message) => {
      $('login-error').textContent = message;
    },
  });
}

$('apple-login').addEventListener('click', async () => {
  const btn = $('apple-login');
  btn.disabled = true;
  $('login-error').textContent = '';
  try {
    if (await appleLogin()) loginDone();
  } catch (err) {
    track('login_fail', { provider: 'apple', msg: err.message });
    $('login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('google-native-login').addEventListener('click', async () => {
  const btn = $('google-native-login');
  btn.disabled = true;
  $('login-error').textContent = '';
  try {
    if (await googleNativeLogin()) loginDone();
  } catch (err) {
    track('login_fail', { provider: 'google_app', msg: err.message });
    $('login-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('dev-login').addEventListener('click', async () => {
  try {
    await devLogin('local');
    loginDone();
  } catch (err) {
    $('login-error').textContent = `${err.message} (worker/.dev.vars에 DEV_LOGIN=1이 있어야 해요)`;
  }
});

function loginDone() {
  closeOverlay('login');
  const after = loginAfter;
  loginAfter = null;
  const me = currentUser();
  toast(`${me?.nickname ?? ''}님, 반가워요`);
  if (me && !me.nicknameSet) openNickname({ after });
  else after?.();
}

let nicknameAfter = null;

function openNickname({ after = null } = {}) {
  const me = currentUser();
  if (!me) return;
  nicknameAfter = after;
  const first = !me.nicknameSet;
  nicknameDraft = { ...me.avatar };
  $('nickname-title').textContent = first ? '캐릭터와 닉네임을 정해 주세요' : '닉네임 바꾸기';
  $('nickname-lead').textContent = first
    ? '처음 쓸 캐릭터를 골라요. 다른 캐릭터는 포인트를 모아서 열 수 있어요. 닉네임은 이번에는 무료로 정할 수 있어요.'
    : `닉네임을 바꾸면 ${NICKNAME_CHANGE_COST}포인트가 들어요. 지금 ${me.points.toLocaleString()}포인트가 있어요.`;
  $('nickname-avatar').hidden = first;
  $('pick-char').hidden = !first;
  $('nickname-save').textContent = first ? '이대로 시작하기' : `${NICKNAME_CHANGE_COST}P로 바꾸기`;
  if (first) renderCharPicker();
  else $('nickname-avatar').innerHTML = renderAvatar(me.avatar, { size: 96, round: true });
  $('nickname-input').value = me.nickname;
  $('nickname-error').textContent = '';
  openOverlay('nickname');
  $('nickname-input').focus();
  $('nickname-input').select();
}

let nicknameDraft = null;

/** 처음 로그인할 때 고르는 기본 캐릭터 (무료 캐릭터) */
function renderCharPicker() {
  const box = $('pick-char');
  box.replaceChildren();
  for (const it of ITEMS.filter((i) => i.slot === 'animal' && i.price === 0)) {
    const b = el('button', 'pick');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(nicknameDraft.animal === it.id));
    b.setAttribute('aria-label', it.name);
    const art = el('span', 'pick-art');
    art.innerHTML = renderAvatar({ ...nicknameDraft, animal: it.id }, { size: 64, round: true });
    b.append(art, el('span', 'pick-name', it.name));
    b.addEventListener('click', () => {
      nicknameDraft = { ...nicknameDraft, animal: it.id };
      renderCharPicker();
      box.querySelector('[aria-checked="true"]')?.focus();
    });
    box.append(b);
  }
}

$('nickname-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = $('nickname-input').value.replace(/\s+/g, ' ').trim();
  if (!name) {
    $('nickname-error').textContent = '닉네임을 입력해 주세요';
    return;
  }
  const btn = $('nickname-save');
  const me0 = currentUser();
  if (me0?.nicknameSet && name === me0.nickname) {
    // 그대로면 포인트 없이 닫는다
    closeOverlay('nickname');
    return;
  }
  if (me0?.nicknameSet && me0.points < NICKNAME_CHANGE_COST) {
    $('nickname-error').textContent = `포인트가 부족해요. ${NICKNAME_CHANGE_COST - me0.points}포인트 더 모아야 해요`;
    return;
  }
  btn.disabled = true;
  try {
    const me = currentUser();
    const changes = { nickname: name };
    if (me && !me.nicknameSet && nicknameDraft && nicknameDraft.animal !== me.avatar.animal) changes.avatar = nicknameDraft;
    await saveProfile(changes);
    closeOverlay('nickname');
    const after = nicknameAfter;
    nicknameAfter = null;
    after?.();
  } catch (err) {
    $('nickname-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
// 닉네임 창은 바깥을 눌러 닫으면 지금 닉네임을 그대로 쓴다.
$('nickname').addEventListener('click', (ev) => {
  if (ev.target !== $('nickname')) return;
  const me = currentUser();
  closeOverlay('nickname');
  if (me && !me.nicknameSet) {
    const changes = { nickname: me.nickname };
    if (nicknameDraft && nicknameDraft.animal !== me.avatar.animal) changes.avatar = nicknameDraft;
    saveProfile(changes).catch(() => {});
  }
  const after = nicknameAfter;
  nicknameAfter = null;
  after?.();
});

/* ---------------------------------------------------------------- 내 아바타 (꾸미기·상점) */

const closet = { slot: 'animal', draft: null };

function lockIcon() {
  const box = el('span', 'lock');
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.4" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="15.2" r="1.7" fill="#fff"/><path d="M12 15.6v2.4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>';
  return box;
}

function owns(me, id) {
  return id === null || ITEM_BY_ID[id]?.price === 0 || me.owned.includes(id);
}

function sameAvatar(a, b) {
  return SLOTS.every((s) => (a[s.id] ?? null) === (b[s.id] ?? null));
}

function showCloset() {
  const me = currentUser();
  if (!me) {
    if (loginAvailable()) openLogin({ after: showCloset });
    return;
  }
  leaveGameState();
  setUrlRoom(null);
  closet.draft = { ...me.avatar };
  show('closet');
  renderCloset();
  refreshMe();
  if (POGL) loadShop().then(renderCloset);
}

function renderCloset() {
  const me = currentUser();
  if (!me || $('closet').hidden) return;
  const draft = closet.draft;
  $('closet-points').textContent = `${me.points.toLocaleString()}P`;
  $('closet-preview').innerHTML = renderAvatar(draft, { size: 168, title: `${me.nickname}의 아바타` });
  $('closet-nickname').textContent = me.nickname;
  $('closet-nickname').classList.remove('has-pass');
  markPass($('closet-nickname'), me.pass);

  const tabs = $('slot-tabs');
  tabs.replaceChildren();
  for (const s of SLOTS) {
    const b = el('button', '', s.name);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(s.id === closet.slot));
    b.addEventListener('click', () => {
      closet.slot = s.id;
      renderCloset();
    });
    tabs.append(b);
  }

  const grid = $('item-grid');
  grid.replaceChildren();
  const slot = SLOTS.find((s) => s.id === closet.slot);
  const options = [...(slot.optional ? [null] : []), ...ITEMS.filter((it) => it.slot === closet.slot).map((it) => it.id)];
  for (const id of options) {
    const item = id ? ITEM_BY_ID[id] : null;
    const have = owns(me, id);
    const card = el('button', 'item');
    card.type = 'button';
    card.setAttribute('role', 'listitem');
    card.setAttribute('aria-pressed', String((draft[closet.slot] ?? null) === id));
    if ((me.avatar[closet.slot] ?? null) === id) card.classList.add('worn');
    if (!have) card.classList.add('locked');
    if (!have && item.price > me.points) card.classList.add('short');
    if (id) {
      const art = el('span', 'item-art');
      art.innerHTML = renderAvatar({ ...draft, [closet.slot]: id }, { size: 72 });
      if (!have) art.append(lockIcon());
      card.append(art);
    } else {
      card.append(el('span', 'none-mark', '없음'));
    }
    card.append(el('span', 'item-name', item ? item.name : '안 쓰기'));
    card.append(el('span', 'item-state', have ? (item?.price === 0 || !item ? '기본' : '가지고 있음') : `${item.price.toLocaleString()}P`));
    card.setAttribute('aria-label', `${item ? item.name : '안 쓰기'}, ${have ? '가지고 있음' : `잠김, ${item.price}포인트로 열기`}`);
    card.addEventListener('click', () => {
      closet.draft = { ...closet.draft, [closet.slot]: id };
      renderCloset();
    });
    grid.append(card);
  }
  renderClosetBar();
  if (POGL) renderPassLine(toast, renderCloset);
}

/** 아래 막대: 고른 아이템 사기 또는 저장 */
function renderClosetBar() {
  const me = currentUser();
  const bar = $('closet-bar');
  const draft = closet.draft;
  const changed = !sameAvatar(draft, me.avatar);
  const unowned = SLOTS.map((s) => draft[s.id]).filter((id) => !owns(me, id));
  const action = $('closet-action');
  bar.hidden = !changed;
  if (!changed) return;
  action.disabled = false;
  if (unowned.length) {
    // 아직 없는 아이템이 있으면 먼저 산다 (지금 보고 있는 칸의 아이템 우선)
    const id = unowned.includes(draft[closet.slot]) ? draft[closet.slot] : unowned[0];
    const item = ITEM_BY_ID[id];
    action.dataset.buy = id;
    action.textContent = `${item.name} ${item.slot === 'animal' ? '열기' : '사기'} · ${item.price.toLocaleString()}P`;
    if (item.price > me.points) {
      action.disabled = true;
      $('closet-bar-text').textContent = `포인트가 ${(item.price - me.points).toLocaleString()} 모자라요. 게임을 끝내면 포인트를 받아요.`;
    } else {
      $('closet-bar-text').textContent = `사면 ${(me.points - item.price).toLocaleString()}P가 남아요`;
    }
  } else {
    delete action.dataset.buy;
    action.textContent = '이대로 입기';
    $('closet-bar-text').textContent = '바꾼 모습을 저장하면 랭킹과 같이 하기에서도 보여요';
  }
}

$('closet-action').addEventListener('click', async () => {
  const action = $('closet-action');
  action.disabled = true;
  try {
    if (action.dataset.buy) {
      const item = ITEM_BY_ID[action.dataset.buy];
      await buyItem(item.id);
      sfx('coin');
      toast(`${item.name}을(를) 샀어요`);
    } else {
      await saveProfile({ avatar: closet.draft });
      toast('저장했어요');
    }
  } catch (err) {
    toast(err.message);
  }
  renderCloset();
});

$('closet-reset').addEventListener('click', () => {
  closet.draft = { ...currentUser().avatar };
  renderCloset();
});

$('closet-rename').addEventListener('click', () => openNickname({ after: renderCloset }));

$('delete-account').addEventListener('click', () => {
  confirmExit(
    '계정을 삭제할까요? 포인트, 산 아이템, 아바타, 랭킹 기록이 모두 지워지고 되돌릴 수 없어요.',
    async () => {
      try {
        await deleteAccount();
        if (POGL) await forgetAccount();
        showHome();
        toast('계정을 삭제했어요');
      } catch (err) {
        toast(err.message ?? '잠시 후 다시 시도해 주세요');
      }
    },
    '삭제하기',
  );
});

$('logout').addEventListener('click', () => {
  confirmExit('로그아웃할까요? 포인트와 아바타는 계정에 그대로 남아 있어요.', async () => {
    await logout();
    showHome();
  }, '로그아웃');
});

onAccountChange(() => {
  renderAccountBar();
  renderHomeCard();
  if (ui.kind === 'solo' && solo && !$('game').hidden) renderSolo();
  // 방에 있으면 로그인(또는 바뀐 아바타)을 알린다
  const token = authToken();
  if (token && room.conn) room.conn.send({ type: 'auth', token });
  if (!$('closet').hidden) {
    if (currentUser()) renderCloset();
    else showHome();
  }
});

/* ---------------------------------------------------------------- 시작 */

function boot() {
  paintHomeDice();
  renderAccountBar();
  renderHomeCard();
  if (POGL) {
    initPogl();
    $('set-snow').addEventListener('change', (e) => {
      if (e.target.checked && !winterOn()) {
        setWinter(true);
        $('set-winter').checked = true;
      }
      setSnowMotion(e.target.checked);
    });
    resumeAccount();
  } else refreshMe();
  const params = new URLSearchParams(location.search);
  const linked = POGL ? '' : (params.get('room') ?? '').toUpperCase();
  const active = activeRoom();
  if (active && (!linked || linked === active)) {
    enterRoom(active, nickname());
  } else if (/^[A-Z0-9]{4}$/.test(linked)) {
    showOnline(linked);
    // 카톡 등 메신저 안 브라우저면 앱이 있을 때 앱으로
    if (!inApp) offerApp(linked);
  } else {
    showHome();
  }
  // 앱: 동의 확인 후 AdMob 배너 시작
  if (inApp) startNativeAds();
  // 앱: 초대 링크(https://yahchoo.ohsangplay.com/?room=코드)로 열렸을 때
  if (native) {
    native.App.getLaunchUrl?.().then((r) => r?.url && openInviteLink(r.url)).catch(() => {});
    native.App.addListener('appUrlOpen', (ev) => openInviteLink(ev.url));
  }
}

/** 앱에서 초대 링크를 받으면 그 방 입장 화면으로. 이미 다른 방에 있으면 안내만. */
function openInviteLink(link) {
  let code = '';
  try {
    code = (new URL(link).searchParams.get('room') ?? '').toUpperCase();
  } catch {
    return;
  }
  if (!/^[A-Z0-9]{4}$/.test(code) || code === activeRoom()) return;
  if (!$('lobby').hidden || !$('game').hidden) {
    toast('지금 방에서 나온 뒤 초대 링크를 다시 눌러 주세요');
    return;
  }
  for (const id of ['rules', 'confirm', 'watchers']) closeOverlay(id);
  showOnline(code);
}

boot();

/* ---------------------------------------------------------------- 안드로이드 뒤로가기 */
// 팝업이 열려 있으면 닫고, 게임·대기실은 나가기 확인, 다른 화면은 처음으로, 처음 화면에서는 앱 종료 확인.
function onAndroidBack() {
  const open = [...document.querySelectorAll('.overlay:not([hidden])')].pop();
  if (open) {
    if (open.id === 'result') nudgeResult();
    else if (open.id === 'confirm' || open.id === 'rules' || open.id === 'login' || open.id === 'watchers') closeOverlay(open.id);
    return; // 닉네임 정하기·추적 안내는 버튼으로만 닫는다
  }
  if (!$('home').hidden) {
    confirmExit('오늘도 야추를 종료할까요?', () => native.App.exitApp(), '종료');
    return;
  }
  if (!$('game').hidden) return void $('game-exit').click();
  if (!$('lobby').hidden) return void $('lobby-leave').click();
  showHome();
}
if (native?.platform === 'android') native.App.addListener('backButton', onAndroidBack);

/* ---------------------------------------------------------------- 서버 연결 데워 두기 */
// 혼자 하기는 굴릴 때마다 서버에 묻는다. 생각하는 동안 연결이 끊기면 다음 굴리기 때 다시 연결하느라
// (해외로 연결되는 회선에서는 1~3초) 주사위가 오래 돈다. 게임 화면이 보이는 동안 20초마다 가볍게 두드려 연결을 유지한다.
const WARM_MS = 20_000;
let warmTimer = null;
function warmServer() {
  const base = apiBase();
  if (!base || document.hidden || $('game').hidden || ui.kind !== 'solo') return;
  fetch(`${base}/api/health`, { cache: 'no-store' }).catch(() => {});
}
function keepWarm() {
  clearInterval(warmTimer);
  warmTimer = setInterval(warmServer, WARM_MS);
}
document.addEventListener('visibilitychange', () => {
  // 앱·탭으로 돌아오면 바로 한 번 연결해 둔다
  if (!document.hidden) warmServer();
});
keepWarm();
