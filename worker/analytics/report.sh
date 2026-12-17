#!/usr/bin/env bash
# 사용 기록 요약 (마크다운). 사용법: analytics/report.sh --remote | --local  [일수=7]
# GitHub Actions(stats.yml)에서는 결과를 작업 요약(Job summary)에 붙인다.
set -uo pipefail
cd "$(dirname "$0")/.."
WHERE="${1:---remote}"
DAYS="${2:-7}"
SINCE="(strftime('%s','now') - ${DAYS}*86400) * 1000"
KDAY="date(at/1000 + 32400, 'unixepoch')"

q() { # 제목, SQL → 마크다운 표
  local title="$1" sql="$2" out
  echo "### $title"
  out=$(npx wrangler d1 execute yacht-dice "$WHERE" --json --command "$sql" 2>/dev/null)
  if ! echo "$out" | jq -e '.[0].results' >/dev/null 2>&1; then echo "_조회 실패_"; echo; return; fi
  echo "$out" | jq -r '
    .[0].results as $r
    | if ($r | length) == 0 then "_기록 없음_"
      else ($r[0] | keys_unsorted) as $k
        | ("| " + ($k | join(" | ")) + " |"),
          ("|" + ($k | map("---") | join("|")) + "|"),
          ($r[] | "| " + ([.[$k[]] | if . == null then "-" else tostring end] | join(" | ")) + " |")
      end'
  echo
}

echo "## 오늘도 야추 사용 기록 (최근 ${DAYS}일, 한국 시간)"
echo

q "날짜별 이용자" "
SELECT ${KDAY} AS 날짜,
       COUNT(DISTINCT device) AS 기기,
       COUNT(DISTINCT CASE WHEN platform='ios' THEN device END) AS ios,
       COUNT(DISTINCT CASE WHEN platform='android' THEN device END) AS android,
       COUNT(DISTINCT CASE WHEN platform IN ('web','mweb') THEN device END) AS 웹,
       COUNT(DISTINCT user_id) AS 로그인
  FROM events WHERE at >= ${SINCE} AND device IS NOT NULL
 GROUP BY 날짜 ORDER BY 날짜 DESC"

q "새로 온 기기와 재방문 (다음날·7일 뒤 다시 온 수)" "
SELECT d.day AS 처음온날, d.value AS 새기기,
       (SELECT value FROM daily_stats WHERE day=d.day AND metric='ret_d1' AND dim='all') AS 다음날재방문,
       (SELECT value FROM daily_stats WHERE day=d.day AND metric='ret_d7' AND dim='all') AS 칠일뒤재방문
  FROM daily_stats d WHERE d.metric='new' AND d.dim='all' ORDER BY d.day DESC LIMIT 14"

q "혼자 하기: 시작·완료·중도 포기" "
SELECT CASE WHEN json_extract(data,'\$.items') THEN '아이템전' ELSE '기본전' END AS 규칙,
       SUM(name='solo_start') AS 시작, SUM(name='solo_end') AS 완료, SUM(name='solo_abandon') AS 포기,
       ROUND(AVG(CASE WHEN name='solo_end' THEN json_extract(data,'\$.score') END)) AS 평균점수,
       ROUND(AVG(CASE WHEN name='solo_end' THEN json_extract(data,'\$.ms') END)/60000.0, 1) AS 평균분,
       ROUND(AVG(CASE WHEN name='solo_abandon' THEN json_extract(data,'\$.filled') END), 1) AS 포기때칸수
  FROM events WHERE at >= ${SINCE} AND name IN ('solo_start','solo_end','solo_abandon')
 GROUP BY 규칙"

q "같이 하기: 방식별" "
SELECT json_extract(data,'\$.mode') AS 방식,
       CASE WHEN json_extract(data,'\$.items') THEN '아이템전' ELSE '기본전' END AS 규칙,
       SUM(name='room_create') AS 방생성, SUM(name='match_start') AS 시작,
       SUM(name='match_end' AND COALESCE(json_extract(data,'\$.reason'),'') <> 'idle') AS 끝,
       SUM(name='match_end' AND json_extract(data,'\$.reason') = 'idle') AS 못끝내고닫힘,
       SUM(name='match_leave' AND json_extract(data,'\$.phase')='playing') AS 나가기버튼,
       SUM(name='match_drop') AS 앱닫음·끊김
  FROM events WHERE at >= ${SINCE} AND name IN ('room_create','match_start','match_end','match_leave','match_drop')
 GROUP BY 방식, 규칙 ORDER BY 방생성 DESC"

q "초대 흐름" "
SELECT SUM(name='invite' AND json_extract(data,'\$.how')!='cancel') AS 초대보냄,
       SUM(name='app_open' AND json_extract(data,'\$.invite')) AS 초대링크로접속,
       SUM(name='room_join' AND NOT json_extract(data,'\$.watch')) AS 방입장,
       SUM(name='room_join' AND json_extract(data,'\$.watch')) AS 관전입장
  FROM events WHERE at >= ${SINCE}"

q "아이템 사용 (혼자+같이)" "
SELECT json_extract(data,'\$.item') AS 아이템,
       SUM(name IN ('solo_item','match_item')) AS 사용,
       SUM(name IN ('solo_buy','match_buy')) AS 포인트구매
  FROM events WHERE at >= ${SINCE} AND name IN ('solo_item','match_item','solo_buy','match_buy')
 GROUP BY 아이템 ORDER BY 사용 DESC"

q "포인트·광고·계정" "
SELECT name AS 이벤트, COUNT(*) AS 횟수
  FROM events WHERE at >= ${SINCE}
   AND name IN ('login','login_fail','nickname','shop_buy','avatar_change','double_points','ad_reward','jeer','cheer','account_delete','rank_submit','solo_claim')
 GROUP BY name ORDER BY 횟수 DESC"

q "화면별 머문 시간 (다른 화면으로 가거나 앱을 내린 때 기준)" "
SELECT 화면, COUNT(*) AS 횟수, ROUND(AVG(ms)/1000.0, 1) AS 평균초, ROUND(SUM(ms)/60000.0, 1) AS 합계분 FROM (
  SELECT json_extract(data,'\$.from') AS 화면, json_extract(data,'\$.stayMs') AS ms
    FROM events WHERE at >= ${SINCE} AND name='screen' AND json_extract(data,'\$.from') IS NOT NULL
  UNION ALL
  SELECT json_extract(data,'\$.s'), json_extract(data,'\$.stayMs')
    FROM events WHERE at >= ${SINCE} AND name='app_hide' AND json_extract(data,'\$.s') IS NOT NULL
) GROUP BY 화면 ORDER BY 합계분 DESC"

q "오류 (버전별)" "
SELECT name AS 종류, COALESCE(platform,'서버') AS 플랫폼, COALESCE(ver,'-') AS 버전,
       COALESCE(json_extract(data,'\$.msg'),'') AS 내용, COALESCE(json_extract(data,'\$.where'), json_extract(data,'\$.place')) AS 위치,
       COUNT(*) AS 횟수, COUNT(DISTINCT device) AS 기기
  FROM events WHERE at >= ${SINCE} AND name IN ('client_error','server_error')
 GROUP BY 1,2,3,4,5 ORDER BY 횟수 DESC LIMIT 15"

q "연결 끊김·오프라인" "
SELECT name AS 이벤트, COALESCE(platform,'-') AS 플랫폼, COUNT(*) AS 횟수, COUNT(DISTINCT device) AS 기기
  FROM events WHERE at >= ${SINCE} AND name IN ('ws_reconnect','solo_offline')
 GROUP BY 1,2 ORDER BY 횟수 DESC"

q "버전 분포 (최근 접속 기준)" "
SELECT COALESCE(platform,'-') AS 플랫폼, COALESCE(ver,'-') AS 버전, COUNT(*) AS 기기
  FROM devices WHERE last_at >= ${SINCE} GROUP BY 1,2 ORDER BY 기기 DESC"
