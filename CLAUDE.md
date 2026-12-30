# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 명령어

```bash
pnpm dev          # 개발 서버 실행 (localhost:3000)
pnpm build        # 프로덕션 빌드
pnpm start        # 프로덕션 서버 실행
pnpm lint         # ESLint 검사
pnpm test         # 크롤 파서·후보 명단·전적 테스트 (tests/)
pnpm prettier --write "src/**/*.{ts,tsx,json,css}"  # 전체 포맷팅
```

데이터베이스 셋업: `npx tsx --env-file=.env.local scripts/setup-db.ts`

Node.js는 `package.json`의 `engines.node`를 **24.x**로 고정한다. Vercel은 이 값을 프로젝트 설정보다 우선해 빌드·함수를 24.x 최신 패치로 돌린다. 로컬도 Node 보안 릴리스가 나오면 같은 24.x 최신 패치로 올린다.

## 아키텍처

**LET'S KO**는 UFC 파이터 고석현 팬 응원 사이트로, 다국어(ko/en)를 지원합니다. Next.js 16 App Router + TypeScript + Tailwind CSS v4 + Supabase + next-intl로 구축되었습니다.

### 페이지 & 라우팅

- `/[locale]` — 메인 페이지: (확정 경기 시 최상단 D-day 배너 `NextFightBanner`) 선수 프로필, AI 예측/확정 경기, 전적, 영상, 뉴스, 챔피언 프리뷰, 다가오는 UFC 이벤트 프리뷰 (ISR 30분, `revalidate: 1800`)
- `/[locale]/schedule` — UFC 경기 일정 페이지: 예정 이벤트 목록 + AI 메인 이벤트 승부 예측 (ISR 24시간)
- `/[locale]/predictions` — 고석현 다음 경기 페이지 (ISR 24시간). 상태를 셋 중 하나로 골라 그린다. 확정 경기가 있으면 Tale of the Tape·AI 승부 예측·"확정 전 AI가 꼽았던 후보"(적중 여부, 접힘). 없으면 AI 후보(최대 3명). 후보도 없으면(생성 실패·배포 직후) h1과 직전 경기 카드
- `/[locale]/rankings` — UFC 체급별 랭킹 페이지 (ISR 24시간)
- `/[locale]/cheer` — 응원 방명록 페이지 (`force-dynamic`, 항상 최신 데이터)
- `/[locale]/youtube` — YouTube 채널 모음 페이지: `src/config/youtube-channels.ts`에 등록된 채널의 최신 업로드 (ISR 30분, 헤더·푸터·사이트맵에 노출)
- `/api/guestbook` — REST API (GET/POST/PATCH/DELETE)
- `/api/guestbook/reactions` — 이모지 리액션 토글 (POST), 허용 이모지: 👊🔥💪❤️👏
- `/api/og` — OG 이미지 동적 생성 (Node.js 런타임, `ImageResponse`)
- `/api/youtube/opponent` — 상대 선수 하이라이트 영상 검색 (GET `?name=`, 최대 3건, 클라이언트 `PredictionDetail`에서 호출, fetch revalidate 24시간)
- `/api/cron/crawl` — 크롤 트리거 엔드포인트 (GitHub Actions가 하루 2회 UTC 05:00·17:00 호출, `CRON_SECRET` 필요)
- `/api/cron/rankings` — 랭킹 전용 크론 (GitHub Actions 주 1회 호출, `maxDuration = 30`, `CRON_SECRET` 필요, 저장 후 `/rankings` 한/영 자체 워밍)

### 다국어 (i18n)

- URL 기반 로케일: `/ko` (기본값), `/en`
- `src/proxy.ts`(Next 16에서 `middleware` 파일 규칙을 대체)에서 next-intl 로케일 라우팅 처리. `localePrefix: "as-needed"`라 기본 로케일은 접두사가 빠진다(`/ko/rankings` → `/rankings` 307)
- 루트 `i18n/` 디렉토리: `routing.ts` (로케일 정의), `request.ts` (메시지 로드) — `next.config.ts`에서 `createNextIntlPlugin("./i18n/request.ts")` 연결
- 번역 파일: `src/messages/{ko,en}.json` (네임스페이스: `hero`, `nav`, `guestbook`, `schedule` 등)
- Next.js 15+에서 `params`는 Promise — 반드시 `await params` 사용

### 데이터 흐름

**Supabase → 캐시 JSON 폴백** 패턴이 모든 데이터에 공통 적용됩니다.

- **선수 통계**: `fighter_stats` 테이블 → `cached-stats.json`. 로더 `src/lib/data/stats.ts`의 `getFighterStats()`(메인·예측 페이지 공용). 전적 0-0-0 등 비정상 데이터면 캐시로 폴백. UFC 선수 페이지는 한 번에 세 경기만 주므로 크롤은 새 경기가 안 나올 때까지 다음 쪽을 읽고, 크롤과 로더 모두 `completeFightHistory()`(`src/lib/fight-history.ts`)로 UFC 이전 경기와 대회명을 `cached-stats.json`에서 채운다. 2026-12까지 화면에 최근 세 경기만 나와 UFC 데뷔 승리가 빠져 있었다. 새 경기의 `event`(대회명)는 빈 문자열이라 화면에 쓸 때 거른다. 전적 `date`는 `YYYY-MM-DD`가 아니라 `Nov. 7, 2026` 같은 텍스트라(캐시 JSON만 ISO) 날짜끼리 비교하기 전에 `toCalendarDate()`로 맞춘다. 맞추지 않고 문자열 비교했다가 후보 재사용이 한 번도 걸리지 않는 버그가 로컬 크롤에서 드러났다(2026-11). 크롤이 전적을 못 읽은 날엔 크롤 라우트가 **직전 행의 `fightHistory`를 이어 저장**한다. 더 거슬러 올라가지 않는 이유는 잘못 파싱된 옛 전적이 되살아나지 않게 하기 위함. 전적 AJAX 실패는 크롤을 멈추지 않으므로 응답 `results.stats`의 `fightHistory`(건수)·`fightHistoryCarriedOver`·`fightHistoryIssue`(끊긴 단계, 경기 수가 전적 숫자와 다를 때도)로 확인한다. 2026-11 투르만전이 화면 전적에서 빠진 원인이 이 실패였고, 당시 응답에는 아무 신호가 없었다
- **전적 히스토리 파싱**: UFC 선수 페이지 전적 카드에서 `__plaque`("Win" 배지)는 **승자 코너 div 안에만** 렌더되므로 plaque 클래스를 읽으면 모든 경기가 `win`이 된다(2026-09 패배가 승으로 표시된 원인). 고석현 코너(`__red-image`/`__blue-image` 중 `seokhyeon-ko` 링크를 가진 쪽) div의 `win`/`loss` 클래스로 판정한다. 상대 이름도 headline `<a>`에는 성만 들어 있어 코너 헤드샷 파일명에서 `extractNameFromImageUrl()`로 풀네임을 복원한다
- **UFC 랭킹**: `ufc_rankings` 테이블 → `cached-rankings.json`. 로더는 `src/lib/data/getRankings()` 공통 함수 사용(메인·랭킹 페이지 공유). UFC 페이지 반응형 중복 마크업으로 체급이 2번 저장되는 문제를 `dedupeDivisions()`(divisionSlug 기준)로 방어 — 미적용 시 `ChampionsPreview`에서 React duplicate key 에러 발생
- **AI 상대 예측**: `opponent_predictions` 테이블 → `cached-predictions.json`. 로더 `src/lib/data/getPredictions()`. `candidatePool` 표시가 없는 행의 후보는 `keepRankedCandidates()`가 버린다. 2026년 행은 순위표 크롤이 빈 채로 AI가 기억에서 지어낸 후보라 은퇴한 선수와 다른 체급 선수에게 가짜 순위가 붙어 있었다. 후보가 없으면 메인은 "다음 경기 준비 중", 예측 페이지는 직전 경기 카드를 띄운다. 수동 오버라이드 `confirmed-fight.json`이 있으면 자동 감지보다 우선하되, AI 승부 예측(`aiPrediction`)은 DB에 저장된 확정 경기가 **같은 상대(`name.en`)일 때만** 오버라이드에 이어붙인다(`mergeOverridePrediction`). 오버라이드 JSON에 `aiPrediction`을 직접 넣으면 그 값이 우선
- **고석현 확정 경기**: 크롤 시 `detectKoConfirmedFight()`가 일정에서 고석현 매치를 자동 감지해 `opponent_predictions.data.confirmedFight`에 부착 → `ConfirmedFightCard`/`NextFightBanner`로 표시. 자동 감지 실패 대비 `confirmed-fight.json` 수동 안전망. `ConfirmedFight.aiPrediction`(고석현 승률·승부 분석 한/영·`generatedAt`)은 크롤이 `analyzeConfirmedFight()`로 붙이며, `/predictions` 확정 분기가 Tale of the Tape 아래에 `WinProbabilityBar`·`AnalysisCard`로 표시한다. 없으면(구버전 데이터·생성 실패) 카드만 표시. 끝난 경기는 `isConfirmedFightOver()`(경기일 다음 날까지 유지, 이틀째부터 만료)로 걸러 오버라이드·DB 값 모두 화면과 크롤에서 빠진다. 만료가 없던 2026-11에는 끝난 투르만전이 오버라이드에 남아 크롤이 매번 그 경기를 다시 저장했고, 확정 경기가 있다고 판단해 상대 예측 생성도 계속 건너뛰었다
- **UFC 경기 일정 + AI 승부 예측**: `ufc_schedule` 테이블 → `cached-schedule.json`. 두 데이터(이벤트 + 예측)를 하나의 JSONB blob(`UfcSchedule`)으로 저장. 로더는 `src/lib/data/schedule.ts`의 `getSchedule()` 공통 함수 사용(메인·일정 페이지 공유, `enrichImages` 옵션으로 헤드샷 보완 여부 선택)
- **이벤트명**: 크롤러가 ufc.com 슬러그에서 `deriveEventName()`(`schedule-utils.ts`)으로 derive. UFC가 스폰서 접두어를 붙인 슬러그(`cryptocom-ufc-331`)를 쓰므로 `^ufc-` 시작 고정이 아니라 **슬러그 어디서든** `ufc-<숫자>`를 찾아야 함 — 시작 고정이면 넘버링 대회가 "UFC Fight Night"으로 잘못 표기됨(issue #33)
- **파이터 한국어명**: `fighter_names_ko` 테이블(`name_en` PK) + 리포지토리 시드 `src/data/fighter-names-ko.json`(현역 로스터 456명). 로더 `src/lib/data/fighter-names.ts`의 `loadFighterNamesKo()`가 DB 행 위에 **시드를 덮어써** 병합(`cache()`로 요청당 1회 쿼리) — 사람이 검수해 커밋한 값이 기계 번역보다 우선이라 오역은 시드 JSON 한 줄만 고쳐 배포하면 되고 DB는 손대지 않아도 된다(`confirmed-fight.json` 수동 오버라이드와 같은 방향). 시드가 있어 배포 직후·DB 미접근 로컬에서도 동작. 크롤은 **사전에 없는 이름만** Gemini 배치 번역(실행당 상한 80명, 40명씩 배치)해 신규 행만 추가하므로 한 번 정해진 표기가 고정됨. 일정은 `attachFighterNamesKo()`, 랭킹은 `attachRankingNamesKo()`로 `nameKo` 주입. 시드 JSON은 서버 번들에만 포함(약 19KB) — 클라이언트로는 화면에 뜬 이름 문자열만 전달
- **YouTube 영상**: YouTube Data API v3 (`src/lib/youtube.ts`). 메인 영상 섹션은 `searchYouTubeVideos(order)`로 최신순 30분·인기순 24시간 캐시, `/youtube` 페이지는 `fetchChannelUploads`/`fetchChannelInfos`로 30분(`CHANNEL_CACHE_SECONDS`) 캐시. 채널 목록은 `src/config/youtube-channels.ts`에 객체 한 줄로 추가하고 `uploadsPlaylistId`는 `channelId`의 두 번째 글자만 C에서 U로 바꾼 값
- **뉴스**: Google News RSS 파싱 (`src/lib/news.ts`), ISR 24시간
- **방명록**: `guestbook_messages` 테이블, `/api/guestbook` API
- **닉네임 생성**: `src/lib/nickname-generator.ts` — 로케일 기반 랜덤 닉네임 (예: "행복한 석현")

### UFC 크롤러 체인 (`/api/cron/crawl`)

GitHub Actions가 하루 2회(UTC 05:00·17:00) 호출. `maxDuration = 60`. 부분 실패 시 HTTP 207:

1. `crawlUfcStats()` — 선수 전적/스탯. 파싱 실패 시 `throw` (잘못된 데이터 저장 방지). 전적 히스토리 실패는 non-blocking이며 `{ stats, fightHistoryIssue }`로 끊긴 단계를 함께 반환한다(DB에는 저장하지 않음)
2. `crawlUfcRankings()` — UFC 전 체급 랭킹
3. `resolveOpponentPredictions()` — AI 상대 후보. 경로는 셋이다. 확정 경기가 있으면 직전 `opponents`를 이어 쓰고, 예측 페이지가 이를 "확정 전 AI가 꼽았던 후보"로 보여 준다. 직전 후보가 최근 경기 다음 날 이후에 만들어졌고, 7일(`CANDIDATE_REUSE_DAYS`)이 안 지났고, 실제 사진이 하나라도 있으면(`hasRealOpponentImage()`) 재사용한다. 그 밖에는 `generatePredictions()`(Gemini 4회: 후보 선정 → 상세 분석 3건)로 새로 만든다. 새 경기가 전적에 들어오면 `lastFightDate`가 바뀌어 바로 다시 만든다. "최근 경기 이후 생성" 판정은 `src/lib/prediction-utils.ts`의 `isGeneratedAfterLastFight()`를 크롤·화면이 공유한다
   - 후보 명단: AI는 고르기와 글쓰기만 맡는다. `crawlFightMatrixRankings()`가 고석현 순위 둘레 100명을 읽고 `buildOpponentPool()`(`opponent-pool.ts`)이 붙을 수 있는 UFC 선수만 남긴다. 최근 1년 안에 UFC에서 뛰었고, 맞붙은 적이 없고, 같은 체육관이 아니고, 다음 경기가 안 잡힌 선수를 순위가 가까운 순서로 12명 고른다. 최근 경기 뒤 기사 제목에 나온 선수(지목한 상대)는 경기가 잡혀 있어도 넣는다
   - 사실의 출처: 순위·전적·나이·국적·최근 경기는 순위표, 신장·체중·리치·사진은 UFC 선수 페이지(`scrapeUfcAthlete()`)에서 읽는다. 못 읽은 값은 비우고 화면은 "-"를 띄운다. AI가 낸 숫자를 쓰지 않는다
   - 순위표를 한 명도 못 읽으면 실패로 끝내고 직전 후보를 남긴다. 셀렉터가 깨져 빈 명단이 온 2026년 내내 AI가 후보와 순위를 지어냈고 페이지에는 "FightMatrix 랭킹 기준"이라고 적혀 있었다
   - 예전엔 경기 후 60일간 후보를 만들지 않아 한 경기 주기의 절반가량 예측 페이지가 비었다(2026-07-18 패배 → 09-16, 11-07 승리 → 2027-01 초). 반대로 생성을 매 실행 돌리던 2026-09~10에는 크롤이 60초를 넘겨 68회 중 5회가 504로 끝났고, Gemini 503이 난 날엔 확정 경기까지 저장되지 않았다. 응답 `results.predictions.source`(`confirmed-fight`·`reused`·`generated`)로 어느 경로를 탔는지 확인한다
4. **UFC 일정 + 예측**: `crawlUfcSchedule()` → `generateSchedulePredictions()` → `ufc_schedule` 저장
   - 일정 크롤: CloudFront CDN API(`d29dxerjsp82wz.cloudfront.net`)는 폐기됨(404) → 실질적으로 `www.ufc.com/events` HTML 파싱이 주 소스
   - 저장 이벤트 상한: `MAX_UPCOMING_EVENTS`(`schedule-crawler.ts`) = 10. 두 소스 경로 모두 이 값으로 `slice`하므로 상한 밖 이벤트는 DB에 아예 없고, `detectKoConfirmedFight()`가 훑을 카드에도 없다. 8이던 시절 고석현 확정 경기가 9번째 이벤트라 감지 자체가 불가능했음(2026-09). UFC가 두세 달 앞까지 발표하므로 상한은 그 범위를 덮어야 함
   - 예측 생성: `eventId`로 중복 체크 — 기존 예측 재사용, 새 이벤트만 Gemini 호출. 재사용 시 `eventName`은 현재 이벤트명으로 동기화(이벤트명 표기 수정이 stale 예측에 갇히지 않도록)
   - 파이터 이미지: `enrichFighterImages()` — UFC 선수 페이지 병렬 스크레이핑 (최대 20명)
   - 메인 이벤트 이름: 목록 페이지 헤드샷 파일명 파싱이 실패하면 `fightCard.mainCard[0]` 값으로 백필(`backfillMainEventNames`) — 챔피언 헤드샷(`VAN_JOSHUA_BELT_...png`)에서 성만 뽑히는 문제 방어
5. **파이터 한국어명 번역**: `translateMissingFighterNames()` — 예측 생성과 병렬(Phase 2). 일정 이벤트 + **최신 랭킹**(`collectScheduleFighterNames`/`collectRankingsFighterNames`)에서 이름을 모아 사전 미등재분만 Gemini 호출 후 `fighter_names_ko`에 upsert. 랭킹 크론은 주 1회·30초 예산이라 번역은 하루 2회 도는 이 크롤에서 일괄 처리. 실패는 non-blocking
6. **고석현 확정 경기 감지** (Phase 2.5): `detectKoConfirmedFight(events, { existing, override, koStats, namesKo })`가 일정에서 고석현 매치(`isKoSeokhyeon` 매처)를 찾아 `confirmedFight` 생성 후 `opponent_predictions.data`에 부착. 상대·대회가 기존과 같고 신체 스펙(`height`)까지 있으면 Gemini 재호출 생략, 신규/변경 또는 스펙 미보강(구버전 데이터)이면 나이·국적·전적은 순위표에서, 신장/체중/리치는 UFC 선수 페이지에서 읽고 `describeConfirmedOpponent()`(Gemini)에는 한국어명과 스타일 문구만 받는다(Tale of the Tape 비교용). 못 읽은 값은 비워 그 줄을 뺀다. 프로필이 정해지면 `analyzeConfirmedFight()`로 승부 예측(`aiPrediction`)을 생성하되, 같은 상대·대회의 기존 예측이 있으면 재사용. 일정에 고석현 매치가 없으면 **수동 오버라이드 경기로 예측만 생성**해 DB에 남긴다(프로필은 사람이 채운 값이라 보강하지 않음). 일정 크롤이 실패해도 빈 배열로 호출해 오버라이드 경로는 계속 돈다. 스탯 크롤이 실패한 날엔 DB 최신 `fighter_stats`로 프롬프트를 채우고, 스탯이 없으면 예측만 건너뛴다. 감지·예측 실패는 non-blocking

크롤 완료 후 `revalidatePath()` + `fetch` 워밍으로 `/`, `/schedule`, `/predictions`, `/rankings` 한/영 캐시 갱신. 경로는 `revalidatePath("/[locale]/predictions", "page")`처럼 **파일 경로**로 넘긴다. `/predictions`는 `/ko/predictions`로 rewrite되는 주소라 그대로 넘기면 한국어 페이지만 갱신되지 않는다(2026-12까지 영어 페이지만 하루 두 번 갱신되고 한국어는 최대 24시간 묵었다).

응답의 `stale`은 며칠째 저장이 끊긴 테이블 목록이다(`src/lib/data/freshness.ts`). 비어 있지 않으면 `crawl.yml`의 마지막 스텝이 실패로 끝나 GitHub가 메일을 보낸다.

> **⚠️ 예약 cron은 GitHub Actions로 단일화** — Vercel Hobby 플랜은 `vercel.json` 예약 cron을 자동 실행하지 않아(수동 Run만 동작) `vercel.json`의 crons는 제거함. 대신 GitHub Actions가 스케줄러:
>
> - `.github/workflows/crawl.yml` — 크롤(스탯·일정·예측·확정경기) 하루 2회 UTC 05:00·17:00 + 크롤 함수 60초 예산 밖에서 페이지 워밍(별도 "Warm ISR pages" 스텝으로 6개 경로 호출)
> - `.github/workflows/rankings.yml` — 랭킹 주간 UTC 일요일 06:00 (rankings 엔드포인트는 자체 워밍)
>
> 두 워크플로 모두 `workflow_dispatch`(수동) 지원. 필요 Secrets: `SITE_URL`(path 없는 origin), `CRON_SECRET`. 배포 직후 수동 실행 시 즉시 반영. 크롤 엔드포인트는 60초(Hobby) 초과 방지를 위해 일정 예측 실행당 상한(`MAX_NEW_PREDICTIONS_PER_RUN`)·상대 예측 병렬화·워밍 분리 적용 — 하루 2회라 상한이 있어도 예측이 빠르게 수렴

> **⚠️ Vercel 함수 리전은 반드시 US여야 함** (예: `sfo1`). UFC는 `kr.ufc.com`을 봇/지오 차단하므로 서울(`icn1`) 리전이면 모든 UFC 크롤러가 403으로 실패. 따라서 크롤러는 전부 `www.ufc.com`을 사용하며 영문 페이지가 반환됨 — 스탯 파서는 영/한 라벨을 모두 처리하고, 랭킹은 영문 체급명을 `DIVISION_NAME_KO`로 한글화함. Hobby 플랜은 리전 1개 제한이라 cron만 분리 불가 → 프로젝트 전체가 US 리전 (대시보드 Settings → Functions → Region). 트레이드오프: 동적 라우트(방명록 등)의 한국 사용자 지연 약간 증가, ISR/정적 페이지는 엣지 서빙이라 영향 없음.

### Supabase

- **서버 클라이언트** (`src/lib/supabase/server.ts`): `SUPABASE_SERVICE_ROLE_KEY` 사용, 라우트 핸들러 및 서버 컴포넌트용
- **테이블**:
  - `guestbook_messages` (RLS: read/insert/update/delete)
  - `guestbook_reactions` (이모지 토글, IP당 1개)
  - `fighter_stats` (RLS 없음, 서버 전용)
  - `ufc_rankings` (RLS 없음, 서버 전용)
  - `ufc_schedule` (RLS 없음, 서버 전용) — `{ data: UfcSchedule }` JSONB, `crawled_at` 내림차순 인덱스
  - `fighter_names_ko` (RLS 없음, 서버 전용) — 파이터 영문명 → 한국어명 사전. `name_en` PK로 표기 고정, 크롤은 신규 행만 upsert

### OG 이미지

- **동적 생성**: `/api/og/route.tsx` — Node.js 런타임 필수 (`runtime = "edge"` 불가). `fs.readFileSync`로 `public/images/ko-seokhyeon.png` 로드 후 base64 변환
- **정적 파일**: `public/og.png` — 메타데이터에서 이 파일 참조
- **locale prefix 우회**: `[locale]/layout.tsx`에서 `<head>`에 직접 `<meta property="og:image">` 주입

### 정적 데이터 (`src/data/`)

- `cached-stats.json` — 선수 통계 폴백. `externalRankings` 배열 포함 (FightMatrix 수동 확인값). `fightHistory`는 손으로 확인한 프로 전체 전적이며 화면의 옛 경기와 대회명이 여기서 나온다. `pnpm test`가 전적 숫자와 경기 수가 맞는지 본다
- `cached-rankings.json` — UFC 전 체급 랭킹 폴백
- `fighter-names-ko.json` — 파이터 영문명 → 한국어명 시드 사전(현역 로스터 기준). DB 행보다 **우선**하므로 오역 수정은 이 파일에서 한다. 선수명만 등록 — 이벤트명은 UFC 공식 대회명이라 번역 대상이 아님
- `cached-schedule.json` — UFC 경기 일정 + AI 예측 폴백 (`UfcSchedule` 구조). 배포 초기 또는 Supabase 미접근 시 사용
- `cached-predictions.json` — AI 상대 예측 폴백. 묵은 예측이 뜨지 않게 후보를 비워 둔다
- `confirmed-fight.json` — 고석현 확정 경기 수동 오버라이드 안전망. 자동 감지가 놓칠 때만 `ConfirmedFight` 구조로 채우고, 평소엔 `{}`로 비워둠(비어있으면 무시). 프로필(상대·대회·날짜·장소)만 채우면 되고 `aiPrediction`은 다음 크롤이 이 상대로 생성해 DB에 남긴 뒤 로더가 병합한다. 배포 직후 바로 띄우려면 크롤 워크플로를 수동 실행한다. UFC는 두 달 앞 이벤트를 `www.ufc.com/events` 목록에 아직 안 올리거나 올려도 파이트 카드를 비워두는 경우가 있어, 국내 매체 발표가 먼저 나온 확정 경기는 자동 감지가 불가능하다. **오버라이드는 자동 감지보다 우선하므로, UFC가 카드를 공개해 자동 감지가 잡기 시작하면 반드시 `{}`로 되돌린다**. 경기가 끝난 뒤에는 `getConfirmedOverride()`가 날짜로 스스로 만료시키므로 되돌리지 않아도 화면과 크롤은 풀린다. 파일은 다음 커밋 때 `{}`로 정리한다
- `career-highlights.json` — 커리어 타임라인 이정표 (다국어). 연도는 `cached-stats.json`의 경기 날짜와 맞춘다
- `fighter-bio.json` — 선수 바이오 데이터 (다국어)
- `videos.json` — YouTube API 할당량 초과 시 폴백 영상 메타데이터

### 주요 컨벤션

- **스타일링**: Tailwind CSS v4, `globals.css`에 `@theme inline` 사용. 주요 색상: `#dc2626`. 폰트: Pretendard (`pretendard` 패키지의 dynamic-subset CSS를 `globals.css`에서 import)
- **포맷팅**: Prettier + `@trivago/prettier-plugin-sort-imports` — 큰따옴표, 80자 너비, 2칸 들여쓰기, trailing comma. Import 정렬: CSS → react → next → `@/` 별칭 → node_modules
- **경로 별칭**: `@/*` → `./src/*`
- **등장 애니메이션**: `globals.css`의 `.animate-fade-up`·`.animate-fade-in`·`.animate-scale-in`·`.animate-slide-left`를 쓴다. 지연은 인라인 `animationDelay`. `prefers-reduced-motion` 가드 있음. **`useInView`로 `opacity: isInView ? 1 : 0` 같은 리빌을 만들지 말 것**. 초기값이 false라 서버 렌더 HTML에 인라인 `opacity:0`이 박히고, JS를 실행하지 않는 네이버 Yeti에는 빈 페이지로 읽힌다(2026-09에 메인 62개 요소를 전부 CSS로 전환). `useInView`(`src/hooks/useInView.ts`)는 `StatsCard` 링 게이지 채움 전용으로만 남아 있다
- **컴포넌트**: 서버 컴포넌트 기본, `"use client"`는 애니메이션·인터랙티브에만
- **TypeScript 타입**: `interface` — Props, API 계약 등 외부 계약. `type` — 유니온, 유틸리티 조합
- **방명록 레이트 리미팅**: IP당 30초 쿨다운 (SHA256 해시). 수정/삭제는 localStorage ID + 서버 IP 검증
- **방명록 UI**: 이모지 리액션 `max-w-0 → max-w-72` 슬라이딩 애니메이션. 리액션 토글은 optimistic update — 클릭 즉시 카운트·활성 상태 반영 후 서버 확정값으로 보정, 실패(429 쿨다운·네트워크 오류) 시 롤백+토스트 안내, 같은 이모지 in-flight 중 재클릭 무시(토글 경합 방지)
- **토스트**: sonner 전역 사용 — `AppToaster`(`src/components/common/AppToaster.tsx`)를 `[locale]/layout.tsx`에 1회 마운트(bottom-center, richColors). 클라이언트 컴포넌트에서 `import { toast } from "sonner"` 후 `toast.error(t("..."))` 호출, 메시지는 next-intl 번역 키 사용
- **애널리틱스**: Microsoft Clarity (ID: `vkw0n969lk`, `[locale]/layout.tsx` head 인라인)
- **SEO**: `src/lib/seo/` 3종이 단일 출처다. `site-url.ts`(`SITE_ORIGIN`·`localeUrl`·`localePath`), `metadata.ts`(`buildPageMetadata`, 6개 라우트의 `generateMetadata`가 전부 이걸 호출), `json-ld.ts`(빌더). JSON-LD 출력은 `JsonLd` 컴포넌트가 `@graph` 하나로 묶는다
  - 루트 `layout.tsx`에는 `openGraph`·`twitter`·`keywords`를 두지 말 것. 재정의하지 않는 en 페이지가 한국어 OG를 상속해 `og:locale=ko_KR`로 나간다
  - `i18n/routing.ts`의 `localeDetection: false`는 SEO 목적이다. 켜면 `Accept-Language: en` 요청에서 canonical URL(`/`, `/schedule`)이 307로 `/en/...`에 넘어간다
  - 내부 링크는 반드시 `i18n/navigation`의 `Link`에 locale 없는 경로를 준다. `next/link` + `/${locale}/...`는 307 리다이렉트 URL을 링크하게 된다(2026-09 이전 홈 HTML에서 `/ko/rankings` 12회 대 `/rankings` 1회)
  - `SportsEvent`는 Google 리치 결과 대상이 아니다. 실제로 노출되는 건 `BreadcrumbList`뿐이고 나머지는 엔티티 이해용 보조 신호
  - 확정 경기 브랜치를 **임시 값으로** 검증했다면 빌드 후 **반드시 `{}`로 되돌린다**. 실제 확정 경기가 등록된 상태는 예외이며, 그 해제 조건은 위 정적 데이터 절에 있다
- **DOM 사이드 이펙트**: 컴포넌트 외부 DOM 변경은 반드시 `useEffect` 안에서
- **에러 바운더리**: `[locale]/error.tsx`(런타임 예외, 재시도), `[locale]/not-found.tsx`(404), `global-error.tsx`(레이아웃 예외). 작은 예외가 전체 500으로 확대되는 것을 방지. 데이터 로더/렌더는 옵셔널 체이닝으로 방어(`schedule.predictions ?? []`, `prediction.analysis?.[lang] ?? ""`)
- **날짜 포맷**: 사용자에게 보이는 모든 날짜·예정 이벤트 "오늘" 비교는 `src/lib/date-utils.ts` 경유 (`formatKstLongDate`/`formatEventDate`/`formatKstDate`/`getKstTodayStr`/`getKstDaysUntil`). `getKstDaysUntil(dateStr)`는 D-day 계산(오늘=0, 미래=양수, 과거=음수) — 확정 경기 D-day 배너·카드에 사용. 크롤 원문 날짜(`Nov. 7, 2026`)를 비교할 때는 `toCalendarDate()`로 `YYYY-MM-DD`를 만든다. `toLocaleDateString`/`toISOString().split` 직접 호출 금지 — timeZone 미지정 시 Vercel 서버리스(UTC) 기준이라 KST와 하루 어긋남. 저장용 타임스탬프(`crawledAt`/`updatedAt`/`generatedAt`)는 UTC `toISOString()` 유지
- **파이터 이름**: `name`(영문)이 source of truth — 고석현 매칭(`isKoSeokhyeon`)과 AI 승자 판정(`isPredictedWinner1`)이 이 값을 비교하므로 한국어로 덮어쓰면 카드 강조가 깨진다. 한국어명은 `nameKo`(`LocalizableFighterName`, 일정·랭킹 파이터 공용)에 별도 주입하고 화면 출력은 `displayFighterName(fighter, lang)`(`src/lib/fighter-name-utils.ts`)·`displayWinnerName(prediction, mainEvent, lang)` 경유. 승자 표시명을 `prediction.winner.ko`가 아니라 사전 값으로 해석하는 이유는 같은 카드 안에서 표기가 갈리는 것을 막기 위함
- **파이터 풀네임**: 헤드샷 파일명(`{LAST}_{FIRST}...png`) 파서는 `src/lib/fighter-name-utils.ts`의 `extractNameFromImageUrl()` 하나로 일정 크롤·전적 크롤이 공유한다. UFC 목록 페이지 헤드샷 파일명 파싱이 실패하면 메인 이벤트만 성으로 남는다(예: "Makhachev"). `backfillMainEventNames()`를 크롤 시점과 렌더 시점(`getSchedule()`) 양쪽에서 호출해 같은 이벤트 `fightCard.mainCard[0]`의 풀네임으로 보정 — 렌더에서도 하는 이유는 구버전 저장 데이터가 크롤을 기다리지 않고 즉시 고쳐지도록 하기 위함
- **이벤트명은 번역하지 않음**: `UFC 331: Van vs Pantoja`는 UFC 공식 대회명이라 ko에서도 원문 유지. 사전에는 선수명만 넣는다
- **JSDoc**: 새로 작성하는 컴포넌트·유틸 함수에 반드시 JSDoc 작성. 설명은 한국어로. 컴포넌트는 `@description`, `@param`(props 각각), 유틸 함수는 `@description`, `@param`, `@returns`, 필요 시 `@throws`. 인터페이스 필드는 인라인 `/** */` 주석.

  ```ts
  // 컴포넌트 예시
  /**
   * @description 역할 설명
   * @param props.locale - "ko" | "en"
   */
  export default function MyComponent({ locale }: Props) {}

  // 유틸 함수 예시
  /**
   * @description 함수 역할 설명
   * @param name - 파이터 이름 (영문)
   * @returns 슬러그 문자열
   * @throws 네트워크 오류 시
   */
  export async function myUtil(name: string): Promise<string> {}
  ```

### Gemini AI 연동 (`src/lib/gemini.ts`)

- 모델: `gemini-2.5-flash`
- `analyzeOpponent()` — 상대 선수 분석 (예측 페이지용)
- `analyzeMainEvent(fighter1, fighter2, eventName, weightClass?)` — UFC 이벤트 메인 매치 승부 예측. `winProbability`는 승자 기준 50~100 보장
- `analyzeConfirmedOpponent(nameEn, record?)` — 고석현 확정 상대의 한국어명·국적·파이팅 스타일 보강 (확정 경기 카드용, 일정 크롤엔 없는 정보)
- `analyzeConfirmedFight(koStats, koRank, fight)` — 고석현 확정 경기 승부 예측(고석현 승률 0~100·승부 분석 한/영). 대회·날짜·상대 프로필을 프롬프트에 넣으며, 응답 스키마·검증은 `analyzeOpponent`와 `requestFightAnalysis`로 공유
- `translateFighterNames(names)` — 파이터 영문명 → 한국어명 일괄 변환. responseSchema가 동적 키 OBJECT를 지원하지 않아 `{ en, ko }` 배열로 받아 맵 변환. 한/일/중 선수는 음역이 아닌 실제 표기(`Seok Hyeon Ko` → `고석현`)를 쓰도록 프롬프트에 명시

### 테스트

테스트 프레임워크 미설정. `pnpm build`로 타입 체크 및 빌드 검증.

### 환경 변수

공개: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SITE_URL`  
비밀: `YOUTUBE_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `CRON_SECRET`, `GOOGLE_SITE_VERIFICATION`, `GOOGLE_GEMINI_API_KEY`

> **주의**: `NEXT_PUBLIC_SITE_URL`은 path 없는 origin만 저장 (`https://example.com`). 코드에서 `new URL(raw).origin`으로 정규화. path 포함 시 OG 이미지 URL에 locale prefix 중복 추가됨
