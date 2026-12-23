-- 랭킹 기록의 출처: 'web' | 'pogl' | 'ios' | 'android' | 'unknown'. 이전 기록은 'unknown'.
-- 화면과 API 응답에는 내보내지 않는다.
ALTER TABLE rankings ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown';
