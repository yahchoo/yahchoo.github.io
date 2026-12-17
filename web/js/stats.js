// 내 기록. 이 기기에 저장한다 (판이 끝날 때 한 번씩 더한다).
import { CATEGORIES, bonusFor, totalFor } from './rules.js';

const KEY = 'yacht.stats';
const RECENT = 20;

/** 칸마다 나올 수 있는 가장 높은 점수 (막대 길이용) */
export const CATEGORY_MAX = {
  ones: 5, twos: 10, threes: 15, fours: 20, fives: 25, sixes: 30,
  choice: 30, fourKind: 30, fullHouse: 28, smallStraight: 15, largeStraight: 30, yacht: 50,
};

function empty() {
  return {
    v: 1,
    since: Date.now(),
    solo: { n: 0, sum: 0, best: null, yacht: 0, bonus: 0, items: 0, recent: [], cats: {} },
    match: { n: 0, first: 0, yacht: 0, modes: {} },
    keys: [],
  };
}

export function loadStats() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s && s.v === 1 && s.solo && s.match) return s;
  } catch {
    // 깨졌으면 새로
  }
  return empty();
}

function save(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // 저장 못 하면 이번만
  }
}

/** 같은 판을 두 번 더하지 않게. 처음이면 true */
function claimKey(s, key) {
  if (s.keys.includes(key)) return false;
  s.keys.push(key);
  if (s.keys.length > 60) s.keys.splice(0, s.keys.length - 60);
  return true;
}

/** 혼자 하기 한 판 끝. sheet: 칸별 점수 */
export function recordSolo(key, sheet, { items = false } = {}) {
  const s = loadStats();
  if (!claimKey(s, key)) return null;
  const total = totalFor(sheet);
  const o = s.solo;
  o.n += 1;
  o.sum += total;
  o.best = o.best === null ? total : Math.max(o.best, total);
  if (sheet.yacht === 50) o.yacht += 1;
  if (bonusFor(sheet) > 0) o.bonus += 1;
  if (items) o.items += 1;
  o.recent.push({ s: total, t: Date.now(), i: items ? 1 : 0 });
  if (o.recent.length > RECENT) o.recent.splice(0, o.recent.length - RECENT);
  for (const cat of CATEGORIES) {
    const v = sheet[cat];
    if (typeof v !== 'number') continue;
    const c = (o.cats[cat] ??= [0, 0, 0]); // 합계, 판 수, 0점 수
    c[0] += v;
    c[1] += 1;
    if (v === 0) c[2] += 1;
  }
  save(s);
  return s;
}

/** 같이 하기 한 판 끝. first: 1등(팀전은 우리 팀 승리) */
export function recordMatch(key, sheet, { mode, first }) {
  const s = loadStats();
  if (!claimKey(s, key)) return null;
  const m = s.match;
  m.n += 1;
  if (first) m.first += 1;
  if (sheet?.yacht === 50) m.yacht += 1;
  const md = (m.modes[mode] ??= [0, 0]);
  md[0] += 1;
  if (first) md[1] += 1;
  save(s);
  return s;
}
