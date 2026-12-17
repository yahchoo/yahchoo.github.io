// 겨울 테마: 12월~2월에는 저절로 켜지고, 설정에서 켜고 끌 수 있다.
const KEY = 'yacht.winter'; // 'on' | 'off' | 없음(자동)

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

/** 설정에서 바꿀 때. 철과 같은 값이면 '자동'으로 돌려 둔다 (다음 철에 다시 저절로 바뀌게). */
export function setWinter(on) {
  try {
    if (!!on === winterSeason()) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    // 저장 못 하면 이번만
  }
  document.documentElement.classList.toggle('winter', !!on);
}

applyWinter();
