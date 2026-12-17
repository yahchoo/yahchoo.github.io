// 효과음. 파일 없이 Web Audio로 그때그때 만든다 (용량 0, 저작권 걱정 없음).
// 소리마다 후보(A·B)가 있으면 PICK에서 고른 것을 쓴다. iPhone 무음 모드에서는 소리가 나지 않는다.

const KEY = 'yacht.sound';
const VOL_KEY = 'yacht.sound.vol';
const TAP_KEY = 'yacht.sound.tap';

let ctx = null;
let master = null;
let noiseBuf = null;
let enabled = true;
let volume = 0.7;
let tapOn = false;
try {
  enabled = localStorage.getItem(KEY) !== '0';
  tapOn = localStorage.getItem(TAP_KEY) === '1';
  const v = Number(localStorage.getItem(VOL_KEY));
  if (localStorage.getItem(VOL_KEY) !== null && v >= 0 && v <= 1) volume = v;
} catch {
  // 저장소를 못 쓰면 기본값
}

function ac() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    const comp = ctx.createDynamicsCompressor();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/* ------------------------------------------------ 기본 재료 */

/** 음 하나. f2가 있으면 그 높이로 미끄러진다. */
function tone(t, f, dur, { type = 'sine', g = 0.25, a = 0.004, f2 = null, dest = master } = {}) {
  const o = ctx.createOscillator();
  const v = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  v.gain.setValueAtTime(0.0001, t);
  v.gain.linearRampToValueAtTime(g, t + a);
  v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(v);
  v.connect(dest);
  o.start(t);
  o.stop(t + dur + 0.02);
  return o;
}

/** 종소리 (배음을 섞어 맑게) */
function bell(t, f, dur = 0.6, g = 0.2) {
  tone(t, f, dur, { g });
  tone(t, f * 2.76, dur * 0.5, { g: g * 0.28 });
  tone(t, f * 5.4, dur * 0.25, { g: g * 0.1 });
}

/** 잡음 한 덩어리 (필터로 소리 결을 정한다) */
function noise(t, dur, { g = 0.3, type = 'bandpass', f = 2000, q = 1, f2 = null, a = 0.002 } = {}) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const fl = ctx.createBiquadFilter();
  fl.type = type;
  fl.frequency.setValueAtTime(f, t);
  if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
  fl.Q.value = q;
  const v = ctx.createGain();
  v.gain.setValueAtTime(0.0001, t);
  v.gain.linearRampToValueAtTime(g, t + a);
  v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(fl);
  fl.connect(v);
  v.connect(master);
  s.start(t, Math.random() * 0.5);
  s.stop(t + dur + 0.02);
  return v;
}

/** 주사위가 바닥에 한 번 닿는 소리 */
function clack(t, g = 0.5, wood = true) {
  noise(t, 0.035, { g, f: 2300 + Math.random() * 1800, q: 2.5 });
  if (wood) tone(t, 170 + Math.random() * 130, 0.06, { type: 'triangle', g: g * 0.45 });
}

/** 지우개로 문지르는 소리 */
function rub(t, dur = 0.4, g = 0.28) {
  const v = noise(t, dur, { g, f: 1700, q: 1.6, a: 0.03 });
  const lfo = ctx.createOscillator();
  const depth = ctx.createGain();
  lfo.frequency.value = 22;
  depth.gain.value = g * 0.8;
  lfo.connect(depth);
  depth.connect(v.gain);
  lfo.start(t);
  lfo.stop(t + dur);
}

const rnd = (a, b) => a + Math.random() * (b - a);

/* ------------------------------------------------ 소리 목록 */

export const SOUNDS = {
  roll: {
    A: (t) => {
      // 나무 판 위로 굴러가다 멈춤: 처음엔 촘촘히, 갈수록 띄엄띄엄
      let at = t;
      for (let i = 0; i < 9; i++) {
        clack(at, 0.55 * (1 - i / 14));
        at += 0.022 + i * 0.012 + rnd(0, 0.02);
      }
      clack(at + 0.05, 0.18);
    },
    B: (t) => {
      // 컵에 넣고 흔든 뒤 쏟기
      for (let i = 0; i < 12; i++) noise(t + i * 0.026 + rnd(0, 0.008), 0.03, { g: 0.22 + (i % 3) * 0.06, f: 4200, q: 4 });
      let at = t + 0.38;
      for (let i = 0; i < 6; i++) {
        clack(at, 0.5 * (1 - i / 9));
        at += 0.03 + i * 0.016;
      }
    },
  },
  hold: { A: (t) => tone(t, 900, 0.07, { f2: 1350, g: 0.16 }) },
  unhold: { A: (t) => tone(t, 1150, 0.07, { f2: 760, g: 0.13 }) },
  pick: {
    A: (t) => {
      // 연필로 톡 적기
      noise(t, 0.025, { g: 0.25, type: 'highpass', f: 3500 });
      tone(t, 620, 0.09, { type: 'triangle', g: 0.22 });
      tone(t + 0.035, 930, 0.1, { type: 'triangle', g: 0.18 });
    },
    B: (t) => tone(t, 280, 0.08, { f2: 900, g: 0.32 }), // 뽁
  },
  zero: { A: (t) => tone(t, 240, 0.16, { type: 'triangle', f2: 150, g: 0.22 }) },
  bonus: {
    A: (t) => {
      [784, 988, 1175, 1568].forEach((f, i) => tone(t + i * 0.08, f, 0.2, { type: 'triangle', g: 0.16 }));
      bell(t + 0.32, 2093, 0.7, 0.12);
    },
  },
  yacht: {
    A: (t) => {
      // 팡파레
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      lp.connect(master);
      [392, 523, 659].forEach((f, i) => tone(t + i * 0.1, f, 0.14, { type: 'sawtooth', g: 0.13, dest: lp }));
      [523, 659, 784, 1047].forEach((f) => tone(t + 0.32, f, 0.85, { type: 'sawtooth', g: 0.08, a: 0.02, dest: lp }));
      for (let i = 0; i < 9; i++) bell(t + 0.35 + rnd(0, 0.8), rnd(2000, 4200), 0.35, 0.05);
    },
    B: (t) => {
      // 반짝이며 올라감
      tone(t, 400, 0.4, { f2: 1600, g: 0.14, a: 0.05 });
      [1047, 1319, 1568, 2093].forEach((f, i) => bell(t + 0.38 + i * 0.05, f, 1.3, 0.13));
      for (let i = 0; i < 7; i++) bell(t + 0.5 + rnd(0, 0.7), rnd(2600, 4600), 0.3, 0.04);
    },
  },
  myturn: {
    A: (t) => {
      bell(t, 659, 0.55, 0.2);
      bell(t + 0.13, 880, 0.7, 0.2);
    },
  },
  tick: { A: (t) => tone(t, 1250, 0.035, { type: 'square', g: 0.05 }) },
  reroll: {
    A: (t) => {
      // 바람 소리 뒤에 '한 번 더!' 딩동 (실제 굴림은 굴리기 버튼으로)
      noise(t, 0.26, { g: 0.22, f: 400, f2: 3200, q: 1.4, a: 0.05 });
      bell(t + 0.2, 1175, 0.4, 0.14);
      bell(t + 0.3, 1568, 0.5, 0.14);
    },
  },
  flip: {
    A: (t) => {
      tone(t, 300, 0.09, { f2: 1400, g: 0.22 });
      tone(t + 0.09, 1400, 0.09, { f2: 700, g: 0.16 });
      clack(t + 0.2, 0.35);
    },
  },
  erase: {
    A: (t) => {
      rub(t, 0.42);
      tone(t + 0.4, 520, 0.12, { type: 'triangle', f2: 380, g: 0.12 });
    },
  },
  spin: {
    // 공격 칸 고르기: 짧은 '틱'을 칸이 바뀔 때마다 (간격은 화면이 정함)
    A: (t, n = 0) => tone(t, 1500 - Math.min(n, 30) * 12, 0.03, { type: 'square', g: 0.06 }),
  },
  hit: {
    // 칸이 정해짐
    A: (t) => {
      tone(t, 196, 0.18, { type: 'triangle', g: 0.3 });
      bell(t, 1047, 0.5, 0.18);
      bell(t + 0.07, 1568, 0.6, 0.14);
    },
  },
  wipe: {
    // 지우개가 점수를 지움
    A: (t) => {
      rub(t, 0.55, 0.32);
      tone(t + 0.5, 900, 0.22, { f2: 260, g: 0.14 });
    },
  },
  none: {
    // 빈 칸이라 지울 게 없음 ("!")
    A: (t) => {
      tone(t, 330, 0.09, { type: 'triangle', f2: 660, g: 0.2 });
      tone(t + 0.1, 880, 0.18, { type: 'triangle', g: 0.17 });
    },
  },
  cheer: {
    A: (t) => {
      noise(t, 0.12, { g: 0.45, type: 'highpass', f: 1800 });
      for (let i = 0; i < 7; i++) bell(t + 0.05 + rnd(0, 0.45), rnd(1200, 2800), 0.4, 0.07);
    },
  },
  hammer: {
    A: (t) => {
      tone(t, 120, 0.12, { type: 'triangle', g: 0.4 });
      noise(t, 0.04, { g: 0.3, f: 1200, q: 1 });
      tone(t + 0.02, 700, 0.11, { f2: 2100, g: 0.26 }); // 뿅
    },
  },
  banana: {
    A: (t) => {
      const o = tone(t, 1200, 0.6, { f2: 240, g: 0.2, a: 0.02 });
      const lfo = ctx.createOscillator();
      const d = ctx.createGain();
      lfo.frequency.value = 9;
      d.gain.value = 30;
      lfo.connect(d);
      d.connect(o.frequency);
      lfo.start(t);
      lfo.stop(t + 0.6);
      tone(t + 0.6, 90, 0.18, { type: 'triangle', g: 0.4 });
      noise(t + 0.6, 0.08, { g: 0.25, f: 600, q: 0.8 });
    },
  },
  win: {
    A: (t) => {
      [523, 659, 784].forEach((f, i) => tone(t + i * 0.11, f, 0.16, { type: 'square', g: 0.07 }));
      tone(t + 0.33, 1047, 0.5, { type: 'square', g: 0.07 });
      bell(t + 0.33, 2093, 0.8, 0.1);
    },
  },
  end: {
    A: (t) => {
      [784, 659, 523].forEach((f, i) => tone(t + i * 0.14, f, i === 2 ? 0.55 : 0.18, { type: 'triangle', g: 0.17 }));
    },
  },
  coin: {
    A: (t) => {
      tone(t, 988, 0.07, { type: 'square', g: 0.07 });
      tone(t + 0.07, 1319, 0.3, { type: 'square', g: 0.07 });
    },
  },
  tap: { A: (t) => tone(t, 1800, 0.018, { g: 0.05 }) },
};

/** 소리마다 쓸 후보 */
export const PICK = Object.fromEntries(Object.keys(SOUNDS).map((k) => [k, 'A']));

/** 소리 내기. delay는 초 단위. */
export function sfx(id, delay = 0, arg) {
  if (!enabled) return;
  const s = SOUNDS[id];
  if (!s || !ac()) return;
  try {
    (s[PICK[id]] ?? s.A)(ctx.currentTime + 0.01 + delay, arg);
  } catch {
    // 소리 실패는 게임에 영향 없음
  }
}

/** 후보를 직접 골라 듣기 (미리 듣기 화면용) */
export function preview(id, variant, delay = 0, arg) {
  if (!ac()) return;
  SOUNDS[id]?.[variant]?.(ctx.currentTime + 0.01 + delay, arg);
}

export function soundOn() {
  return enabled;
}

export function setSound(on) {
  enabled = !!on;
  try {
    localStorage.setItem(KEY, enabled ? '1' : '0');
  } catch {
    // 무시
  }
  if (enabled) ac();
}

export function setVolume(v) {
  volume = Math.max(0, Math.min(1, Number(v) || 0));
  if (master) master.gain.value = volume;
  try {
    localStorage.setItem(VOL_KEY, String(volume));
  } catch {
    // 무시
  }
}

/** 버튼 누름 소리 (기본 꺼짐) */
export function tapSoundOn() {
  return tapOn;
}

export function setTapSound(on) {
  tapOn = !!on;
  try {
    localStorage.setItem(TAP_KEY, tapOn ? '1' : '0');
  } catch {
    // 무시
  }
}

export function tap() {
  if (tapOn) sfx('tap');
}

export function getVolume() {
  return volume;
}
