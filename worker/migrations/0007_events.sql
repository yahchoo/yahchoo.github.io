-- 사용 기록(분석용). 이메일·이름·IP·광고 ID는 저장하지 않는다.
-- device: 기기에서 직접 만든 무작위 ID (광고 ID와 연결하지 않음). 원본 이벤트는 90일 뒤 지우고, 일별 집계(daily_stats)만 계속 남긴다.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  name TEXT NOT NULL,
  src TEXT NOT NULL,          -- server | client
  device TEXT,
  user_id TEXT,
  platform TEXT,              -- web | mweb | ios | android
  ver TEXT,                   -- 앱 버전 (웹은 web)
  country TEXT,               -- Cloudflare가 알려 주는 국가 코드만
  data TEXT                   -- JSON
);
CREATE INDEX IF NOT EXISTS events_at ON events (at);
CREATE INDEX IF NOT EXISTS events_name_at ON events (name, at);
CREATE INDEX IF NOT EXISTS events_device_at ON events (device, at);

-- 기기별 처음·마지막 접속. 재방문율 계산용 (원본 이벤트가 지워져도 남는다).
CREATE TABLE IF NOT EXISTS devices (
  device TEXT PRIMARY KEY,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  platform TEXT,
  ver TEXT,
  country TEXT,
  user_id TEXT
);
CREATE INDEX IF NOT EXISTS devices_first ON devices (first_at);

-- 하루 단위 집계 (한국 시간 기준 날짜). metric 예: dau, new, event, ret_d1, ret_d7
CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT NOT NULL,          -- 2026-12-13
  metric TEXT NOT NULL,
  dim TEXT NOT NULL,          -- 플랫폼, 이벤트 이름 등 (전체는 'all')
  value REAL NOT NULL,
  PRIMARY KEY (day, metric, dim)
);
