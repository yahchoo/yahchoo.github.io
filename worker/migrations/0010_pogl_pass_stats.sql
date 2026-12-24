-- 리포트용: 2배 패스를 처음 산 때. 이 뒤에 끝낸 판을 '구매자의 플레이'로 센다
ALTER TABLE users ADD COLUMN pogl_pass_at INTEGER;
-- 만든 사람·스튜디오의 계정 (0포코 테스트 구매). 리포트에서 뺀다
ALTER TABLE users ADD COLUMN pogl_pass_test INTEGER NOT NULL DEFAULT 0;
-- 지금까지는 전체 공개 전이라 모두 테스트 구매다
UPDATE users SET pogl_pass_test = 1 WHERE pogl_pass = 1;
