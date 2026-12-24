// 겨울 테마: 12월~2월에는 저절로 켜지고, 설정에서 켜고 끌 수 있다.
import { POGL } from './flag.js';

const KEY = 'yacht.winter'; // 'on' | 'off' | 없음(자동)
const MOTION_KEY = 'yacht.snowfall'; // 포글에서만: 'on'이면 눈이 내린다

/** 눈이 움직이는지. 포글에서는 기본으로 끄고 설정에서 켠다. 웹·앱은 늘 true. */
export function snowMotionOn() {
  if (!POGL) return true;
  try {
    return localStorage.getItem(MOTION_KEY) === 'on';
  } catch {
    return false;
  }
}

export function setSnowMotion(on) {
  try {
    localStorage.setItem(MOTION_KEY, on ? 'on' : 'off');
  } catch {
    // 저장 못 하면 이번만
  }
  document.documentElement.classList.toggle('snow-still', !on);
  setSnowfall(snowScreen);
}

export function winterSeason(date = new Date()) {
  const m = date.getMonth() + 1;
  return m === 12 || m <= 2;
}

function stored() {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}

export function winterOn() {
  const v = stored();
  return v ? v === 'on' : winterSeason();
}

export function applyWinter() {
  document.documentElement.classList.toggle('winter', winterOn());
}

/* ------------------------------------------------ 게임 화면에 내리는 눈 (캔버스, 화면을 덮지만 눌리지 않음) */

let canvas = null;
let ctx2d = null;
let flakes = [];
let raf = 0;
let wanted = false;
let last = 0;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function makeFlake(w, h, anywhere) {
  return {
    x: Math.random() * w,
    y: anywhere ? Math.random() * h : -10,
    r: 1.6 + Math.random() * 2.4,
    vy: 22 + Math.random() * 30,
    sway: 10 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    freq: 0.6 + Math.random() * 0.8,
  };
}

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  const n = Math.min(42, Math.round((w * h) / 11000));
  while (flakes.length < n) flakes.push(makeFlake(w, h, true));
  flakes.length = n;
}

function frame(t) {
  raf = 0;
  if (!wanted || document.hidden) return;
  const dt = Math.min(0.05, last ? (t - last) / 1000 : 0);
  last = t;
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx2d.clearRect(0, 0, w, h);
  for (const f of flakes) {
    f.y += f.vy * dt;
    f.phase += f.freq * dt;
    if (f.y > h + 10) Object.assign(f, makeFlake(w, h, false));
    const x = f.x + Math.sin(f.phase) * f.sway;
    ctx2d.beginPath();
    ctx2d.arc(x, f.y, f.r, 0, Math.PI * 2);
    ctx2d.fill();
  }
  raf = requestAnimationFrame(frame);
}

function start() {
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'snowfall';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);
    ctx2d = canvas.getContext('2d');
    window.addEventListener('resize', () => canvas && resize());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && wanted && !raf) {
        last = 0;
        raf = requestAnimationFrame(frame);
      }
    });
  }
  resize();
  // 밝은 화면에서도 보이게: 아주 연한 하늘색 + 흐린 그림자
  ctx2d.fillStyle = 'rgba(226, 236, 250, .95)';
  ctx2d.shadowColor = 'rgba(70, 100, 165, .45)';
  ctx2d.shadowBlur = 3;
  canvas.hidden = false;
  last = 0;
  if (!raf) raf = requestAnimationFrame(frame);
}

function stop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (canvas) canvas.hidden = true;
}

/** 게임 화면일 때 눈을 내린다 (겨울 테마가 켜져 있고, 움직임 줄이기가 아닐 때만) */
export function setSnowfall(active) {
  wanted = !!active && winterOn() && snowMotionOn() && !reduced.matches;
  if (wanted) start();
  else stop();
}

/** 설정에서 바꿀 때. 철과 같은 값이면 '자동'으로 돌려 둔다 (다음 철에 다시 저절로 바뀌게). */
export function setWinter(on) {
  try {
    if (!!on === winterSeason()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // 저장 못 하면 이번만
  }
  document.documentElement.classList.toggle('winter', !!on);
  if (!on) setSnowfall(false);
  else if (snowScreen) setSnowfall(true);
}

let snowScreen = false;
/** 화면이 바뀔 때 (app.js show) */
export function onScreen(screen) {
  snowScreen = screen === 'game';
  setSnowfall(snowScreen);
}

applyWinter();
if (!snowMotionOn()) document.documentElement.classList.add('snow-still');
