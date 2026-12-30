import { toCalendarDate } from "@/lib/date-utils";
import {
  buildFighterNameIndex,
  fighterNameKey,
} from "@/lib/fighter-name-utils";
import { analyzeOpponent, selectOpponents } from "@/lib/gemini";
import {
  KO_DEFAULT_FIGHTMATRIX_RANK,
  getKoFightMatrixRank,
} from "@/lib/ko-stats";
import { fetchNews } from "@/lib/news";
import {
  hasRealOpponentImage,
  isGeneratedAfterLastFight,
  keepRankedCandidates,
} from "@/lib/prediction-utils";
import type { FighterStats } from "@/types/fighter";
import type { OpponentPrediction, PredictionData } from "@/types/prediction";

import {
  KO_FIGHTMATRIX_ID,
  crawlFightMatrixRankings,
  crawlKoProfile,
} from "./fightmatrix-crawler";
import { buildOpponentPool } from "./opponent-pool";
import { scrapeUfcAthlete } from "./ufc-athlete-scraper";

// 후보 생성은 Gemini 4회라 크롤마다 돌리면 60초를 넘긴다(2026-09~10 504). 이 기간 안에는 직전 후보를 이어 쓴다
const CANDIDATE_REUSE_DAYS = 7;
const DAY_MS = 1000 * 60 * 60 * 24;
/** 화면에 내는 후보 수. 은퇴한 선수가 섞일 때를 대비해 한 명 더 고르게 한다 */
const CANDIDATE_COUNT = 3;
/** 지목한 상대를 찾으려고 훑는 기사 수 */
const NEWS_SCAN_LIMIT = 100;

/** 이번 크롤에서 상대 후보를 어디서 가져왔는지. 크롤 응답으로 노출한다 */
export type CandidateSource = "confirmed-fight" | "reused" | "generated";

/**
 * @description 고석현 최근 경기일. 전적 크롤이 빈 날엔 직전 예측 행의 값을 쓴다.
 * 크롤 전적 날짜는 "Nov. 7, 2026" 같은 텍스트라 "YYYY-MM-DD"로 맞춰 저장한다.
 * @param stats - 이번 크롤 스탯
 * @param previous - DB에 저장된 직전 예측 데이터
 * @returns "YYYY-MM-DD" (읽을 수 없으면 원문) 또는 undefined
 */
const resolveLastFightDate = (
  stats: FighterStats | undefined,
  previous: PredictionData | null
): string | undefined => {
  const raw = stats?.fightHistory?.[0]?.date || previous?.lastFightDate;
  return toCalendarDate(raw) ?? raw;
};

/**
 * @description 직전 후보를 그대로 써도 되는지 판정한다. 최근 경기가 바뀌었거나 그 경기 전에 만든 후보면 다시 만든다.
 * @param previous - DB에 저장된 직전 예측 데이터
 * @param lastFightDate - 이번 크롤 기준 최근 경기일
 * @returns 재사용 가능하면 true
 */
const canReuseCandidates = (
  previous: PredictionData | null,
  lastFightDate: string | undefined
): boolean => {
  if (!previous?.opponents?.length) return false;
  // UFC 페이지가 막혀 사진을 한 장도 못 가져온 후보는 다음 크롤에서 다시 만든다
  if (!hasRealOpponentImage(previous.opponents)) return false;
  // 전적 반영이 늦어 옛 경기일로 만든 후보는 생성 시각이 새 경기보다 뒤여도 결과를 모른다
  // 옛 행은 경기일이 크롤 원문 그대로라 양쪽을 맞춰 비교한다
  if (
    toCalendarDate(previous.lastFightDate) !== toCalendarDate(lastFightDate)
  ) {
    return false;
  }
  if (!isGeneratedAfterLastFight(previous)) return false;
  const ageDays =
    (Date.now() - new Date(previous.generatedAt).getTime()) / DAY_MS;
  return ageDays < CANDIDATE_REUSE_DAYS;
};

/**
 * @description 직전 상대 후보를 새로 만들지 않고 이어 쓴다. 확정 경기가 있는 동안과 재사용 기간 안에서 쓴다.
 * @param previous - DB에 저장된 직전 예측 데이터. 없으면 빈 상대 목록으로 시작
 * @param stats - 이번 크롤 스탯. 최근 경기 날짜를 최신으로 맞추는 데 쓴다
 * @returns confirmedFight를 뺀 예측 데이터 (확정 경기는 호출부가 붙인다)
 */
const carryOverPredictions = (
  previous: PredictionData | null,
  stats?: FighterStats
): PredictionData => ({
  generatedAt: previous?.generatedAt ?? new Date().toISOString(),
  koFightMatrixRank:
    previous?.koFightMatrixRank ??
    (stats ? getKoFightMatrixRank(stats) : KO_DEFAULT_FIGHTMATRIX_RANK),
  lastFightDate: resolveLastFightDate(stats, previous),
  opponents: previous?.opponents ?? [],
  candidatePool: previous?.candidatePool,
});

/**
 * @description 이번 크롤의 상대 후보를 정한다. 확정 경기가 있으면 이어 쓰고, 직전 후보가 신선하면 재사용하고, 아니면 새로 만든다.
 * 확정 기간에 이어 쓴 후보는 예측 페이지가 "확정 전 AI가 꼽았던 후보"로 보여 준다.
 * @param stored - DB에 저장된 직전 예측 데이터
 * @param stats - 이번 크롤 스탯. 없으면 생성 시 DB 최신 스탯을 읽는다
 * @param hasConfirmedFight - 이번 크롤에서 확정 경기가 잡혔는지
 * @param namesKo - 영문명 → 한국어명 사전
 * @returns 예측 데이터와 후보 출처
 * @throws 새로 만들어야 하는데 생성이 실패하면
 */
export const resolveOpponentPredictions = async (
  stored: PredictionData | null,
  stats: FighterStats | undefined,
  hasConfirmedFight: boolean,
  namesKo: Record<string, string>
): Promise<{ data: PredictionData; source: CandidateSource }> => {
  const previous = stored && keepRankedCandidates(stored);
  if (hasConfirmedFight) {
    return {
      data: carryOverPredictions(previous, stats),
      source: "confirmed-fight",
    };
  }
  if (canReuseCandidates(previous, resolveLastFightDate(stats, previous))) {
    return { data: carryOverPredictions(previous, stats), source: "reused" };
  }
  return {
    data: await generatePredictions(stats, previous, namesKo),
    source: "generated",
  };
};

/**
 * @description AI 상대 예측 전체 파이프라인. Gemini 4회 호출: 후보 선정 1회 + 상세 분석 3회.
 * 순위·전적·나이·국적·최근 경기는 FightMatrix 순위표에서, 신장·체중·리치·사진은 UFC 선수 페이지에서 읽고 AI는 고르기와 글쓰기만 맡는다.
 * 순위표를 못 읽으면 지어내지 않고 실패로 끝낸다. 그러면 직전 후보가 그대로 남는다.
 * @param stats - 이번 크롤 스탯. 없으면 DB 최신 스탯을 읽는다
 * @param previous - DB에 저장된 직전 예측 데이터. 최근 경기일 폴백과 직전 확정 상대 제외에 쓴다
 * @param namesKo - 영문명 → 한국어명 사전. 기사 제목에서 지목한 상대를 찾고 이름 표기를 맞춘다
 * @returns 예측 데이터 (confirmedFight는 호출부가 붙인다)
 * @throws 스탯이나 순위표가 없거나 후보가 하나도 남지 않으면
 */
export async function generatePredictions(
  stats?: FighterStats,
  previous: PredictionData | null = null,
  namesKo: Record<string, string> = {}
): Promise<PredictionData> {
  // 1. 고석현 스탯 (외부에서 전달받거나 Supabase에서 가져오기)
  let koStats: FighterStats;
  if (stats) {
    koStats = stats;
  } else {
    const { createServerClient } = await import("@/lib/supabase/server");
    const supabase = createServerClient();
    const { data } = await supabase
      .from("fighter_stats")
      .select("data")
      .order("crawled_at", { ascending: false })
      .limit(1)
      .single();

    if (!data?.data) {
      throw new Error("No fighter stats available for prediction");
    }
    koStats = data.data as FighterStats;
  }

  const lastFightDate = resolveLastFightDate(koStats, previous);

  // 2. 순위표·맞붙은 상대·최근 기사
  const [fighters, koProfile, articles] = await Promise.all([
    crawlFightMatrixRankings(getKoFightMatrixRank(koStats)),
    crawlKoProfile(),
    fetchNews(NEWS_SCAN_LIMIT),
  ]);
  const koRank =
    fighters.find((fighter) => fighter.id === KO_FIGHTMATRIX_ID)?.rank ??
    getKoFightMatrixRank(koStats);

  // 3. 붙을 수 있는 선수만 추린 명단
  const nameIndex = buildFighterNameIndex(namesKo);
  const toKoreanName = (name: string) => nameIndex.get(fighterNameKey(name));
  const pool = buildOpponentPool(fighters, {
    koRank,
    facedIds: koProfile.facedIds,
    // 경기 직후엔 전적 반영이 늦을 수 있어 방금 끝난 확정 경기 상대도 함께 뺀다
    excludedNames: [
      ...(koStats.fightHistory ?? []).map((f) => f.opponent),
      ...(previous?.confirmedFight
        ? [previous.confirmedFight.opponent.name.en]
        : []),
    ],
    articles,
    lastFightDate,
    toKoreanName,
  });
  if (pool.length === 0) {
    throw new Error("순위표에 붙을 만한 UFC 선수가 없음");
  }

  // 4. Gemini 호출 1: 명단에서 고르기
  const picks = await selectOpponents(
    koStats,
    koRank,
    pool,
    CANDIDATE_COUNT + 1
  );

  // 5. UFC 선수 페이지에서 사진과 신체 치수 (병렬). 은퇴·계약 종료로 적힌 선수는 뺀다
  const selected = (
    await Promise.all(
      picks.map(async (pick) => ({
        ...pick,
        ...(await scrapeUfcAthlete(pick.name)),
        nameKo: toKoreanName(pick.name) ?? pick.nameKo,
      }))
    )
  )
    .filter((opponent) => !opponent.isInactive)
    .slice(0, CANDIDATE_COUNT);

  // 6. Gemini 호출 2~4: 후보별 상세 분석 (병렬). 분석이 실패한 후보는 50%로 채우지 않고 뺀다
  const analyses = await Promise.allSettled(
    selected.map((opponent) => analyzeOpponent(koStats, koRank, opponent))
  );
  const opponents = selected.flatMap((opponent, i): OpponentPrediction[] => {
    const analysis = analyses[i];
    if (analysis.status === "rejected") {
      console.error(`Analysis failed for ${opponent.name}:`, analysis.reason);
      return [];
    }
    return [
      {
        name: { ko: opponent.nameKo, en: opponent.name },
        imageUrl: opponent.imageUrl,
        country: opponent.country,
        fightMatrixRank: opponent.rank,
        fightingStyle: opponent.fightingStyle,
        record: opponent.record,
        age: opponent.age,
        height: opponent.height,
        weight: opponent.weight,
        reach: opponent.reach,
        lastFightDate: opponent.lastFight?.date,
        matchReasoning: opponent.matchReasoning,
        winProbability: analysis.value.winProbability,
        fightAnalysis: analysis.value.fightAnalysis,
      },
    ];
  });

  if (opponents.length === 0) {
    throw new Error("All opponent analyses failed");
  }

  return {
    generatedAt: new Date().toISOString(),
    koFightMatrixRank: koRank,
    lastFightDate,
    opponents,
    candidatePool: "fightmatrix",
  };
}
