-- 포글 2배 패스를 가진 계정 (이름 옆 별 표시에만 쓴다)
ALTER TABLE users ADD COLUMN pogl_pass INTEGER NOT NULL DEFAULT 0;
