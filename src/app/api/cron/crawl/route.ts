import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

import { detectKoConfirmedFight } from "@/lib/crawl/confirmed-fight";
import {
  collectRankingsFighterNames,
  collectScheduleFighterNames,
  translateMissingFighterNames,
} from "@/lib/crawl/fighter-name-translator";
import { resolveOpponentPredictions } from "@/lib/crawl/prediction-generator";
import type { CandidateSource } from "@/lib/crawl/prediction-generator";
import { crawlUfcSchedule } from "@/lib/crawl/schedule-crawler";
import {
  extractExistingPredictions,
  generateSchedulePredictions,
} from "@/lib/crawl/schedule-prediction-generator";
import { crawlUfcStats } from "@/lib/crawl/ufc-crawler";
import {
  loadFighterNamesKo,
  saveFighterNamesKo,
} from "@/lib/data/fighter-names";
import { findStaleTables } from "@/lib/data/freshness";
import { getConfirmedOverride } from "@/lib/data/predictions";
import { completeFightHistory } from "@/lib/fight-history";
import { createServerClient } from "@/lib/supabase/server";
import type { FightHistoryEntry, FighterStats } from "@/types/fighter";
import type { PredictionData } from "@/types/prediction";
import type { UfcRankings } from "@/types/rankings";
import type { UfcSchedule } from "@/types/schedule";

export const maxDuration = 60;

function serializeError(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (reason && typeof reason === "object" && "message" in reason) {
    return String((reason as { message: unknown }).message);
  }
  return String(reason);
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServerClient();
  const results: Record<string, unknown> = {};

  const loadPreviousFightHistory = async (): Promise<FightHistoryEntry[]> => {
    try {
      const { data } = await supabase
        .from("fighter_stats")
        .select("data")
        .order("crawled_at", { ascending: false })
        .limit(1)
        .single();
      return (data?.data as FighterStats | null)?.fightHistory ?? [];
    } catch {
      return [];
    }
  };

  // Phase 1: 독립 크롤링 병렬 실행 (stats/schedule은 서로 의존성 없음)
  const [statsResult, scheduleRawResult] = await Promise.allSettled([
    (async () => {
      const { stats, fightHistoryIssue } = await crawlUfcStats();
      // 전적 파싱이 빈 날엔 직전 행의 전적을 이어 쓴다. 비운 채 저장하면 로더가 손으로 관리하는 캐시 전적을 띄워 새 경기가 빠진다(2026-11 투르만전)
      // 직전 행만 본다. 더 거슬러 올라가면 잘못 파싱된 옛 전적까지 되살릴 수 있다
      const isEmpty = stats.fightHistory.length === 0;
      const recent = isEmpty
        ? await loadPreviousFightHistory()
        : stats.fightHistory;
      const fightHistory = completeFightHistory(recent);

      // 무효 경기는 전적 숫자에 들어가지 않는다
      const { wins, losses, draws } = stats.record;
      const counted = fightHistory.filter(({ result }) => result !== "nc");
      const countIssue =
        counted.length !== wins + losses + draws
          ? `전적은 ${wins}-${losses}-${draws}인데 경기 목록은 ${counted.length}건`
          : undefined;
      return {
        stats: { ...stats, fightHistory },
        fightHistoryIssue:
          [fightHistoryIssue, countIssue].filter(Boolean).join(", ") ||
          undefined,
        fightHistoryCarriedOver: isEmpty && recent.length > 0,
      };
    })(),
    (async () => {
      const { data: existingRow } = await supabase
        .from("ufc_schedule")
        .select("data")
        .order("crawled_at", { ascending: false })
        .limit(1)
        .single();
      const existingSchedule =
        (existingRow?.data as UfcSchedule | null) ?? null;
      const existingPredictions = extractExistingPredictions(existingSchedule);
      const events = await crawlUfcSchedule();
      return { events, existingPredictions };
    })(),
  ]);

  // 랭킹 크론은 주 1회·30초 예산이라 랭킹 선수명 번역도 하루 2회 도는 이 크롤에서 일괄 처리
  const [namesKoDict, latestRankings] = await Promise.all([
    loadFighterNamesKo().catch(() => ({}) as Record<string, string>),
    (async (): Promise<UfcRankings | null> => {
      try {
        const { data } = await supabase
          .from("ufc_rankings")
          .select("data")
          .order("crawled_at", { ascending: false })
          .limit(1)
          .single();
        return (data?.data as UfcRankings | null) ?? null;
      } catch {
        return null;
      }
    })(),
  ]);

  const latestStats =
    statsResult.status === "fulfilled" ? statsResult.value.stats : undefined;
  const scheduleData =
    scheduleRawResult.status === "fulfilled" ? scheduleRawResult.value : null;

  if (statsResult.status === "rejected") {
    console.error("Stats crawl failed:", statsResult.reason);
  }
  if (scheduleRawResult.status === "rejected") {
    console.error("Schedule crawl failed:", scheduleRawResult.reason);
  }

  // 확정 경기 감지와 상대 예측 이어쓰기가 같은 직전 행을 본다
  const prevPredictionsPromise = (async (): Promise<PredictionData | null> => {
    const { data } = await supabase
      .from("opponent_predictions")
      .select("data")
      .order("crawled_at", { ascending: false })
      .limit(1)
      .single();
    return (data?.data as PredictionData | null) ?? null;
  })();

  // 고석현 확정 경기 감지를 Phase 2(AI 예측)와 병렬 실행해 크리티컬 패스 시간 추가 방지.
  // 기존 confirmedFight를 읽어 상대 미변경 시 Gemini 재호출 생략. 감지 실패는 non-blocking.
  // 일정 크롤이 실패해도 빈 배열로 호출해 수동 오버라이드 경기의 승부 예측은 계속 만든다.
  const confirmedFightPromise: Promise<
    PredictionData["confirmedFight"] | null
  > = (async () => {
    // 스탯 크롤이 실패한 날엔 DB 최신 스탯으로 승부 예측 프롬프트를 채운다.
    // 이 조회까지 실패하면 예측만 건너뛰고 확정 경기 감지 자체는 계속한다.
    const loadStoredStats = async (): Promise<FighterStats | undefined> => {
      if (latestStats) return latestStats;
      try {
        const { data } = await supabase
          .from("fighter_stats")
          .select("data")
          .order("crawled_at", { ascending: false })
          .limit(1)
          .single();
        return (data?.data as FighterStats | null) ?? undefined;
      } catch {
        return undefined;
      }
    };

    const [prevPredictions, koStats] = await Promise.all([
      prevPredictionsPromise,
      loadStoredStats(),
    ]);
    const existing = prevPredictions?.confirmedFight ?? null;
    return detectKoConfirmedFight(scheduleData?.events ?? [], {
      existing,
      override: getConfirmedOverride(),
      koStats,
      namesKo: namesKoDict,
    });
  })().catch((err) => {
    console.error("Confirmed fight detection failed:", err);
    return null;
  });

  // 후보 생성(Gemini 4회)은 확정 경기가 없고 직전 후보가 낡았을 때만 돈다.
  // 매 실행 생성하던 때 크롤이 60초를 넘겨 504가 났다(2026-09~10, 68회 중 5회)
  let opponentsSource: CandidateSource | undefined;
  const opponentPredictionsPromise = (async (): Promise<PredictionData> => {
    const [previous, confirmed] = await Promise.all([
      prevPredictionsPromise,
      confirmedFightPromise,
    ]);
    const { data, source } = await resolveOpponentPredictions(
      previous,
      latestStats,
      Boolean(confirmed),
      namesKoDict
    );
    opponentsSource = source;
    return data;
  })();

  // Phase 2: DB 저장(stats) + AI 예측 + 파이터명 한국어 번역 병렬 실행
  // DB 저장은 I/O 위주라 Gemini 호출과 병렬로 실행 가능
  // 세 Gemini 태스크는 각 내부가 순차이므로 동시 최대 호출 수 = 3
  const [statsSave, predictionsResult, schedulePredResult, namesKoResult] =
    await Promise.allSettled([
      statsResult.status === "fulfilled"
        ? supabase
            .from("fighter_stats")
            .insert({ data: statsResult.value.stats, source: "ufc_korea" })
            .then(({ error }) => {
              if (error) throw error;
            })
        : Promise.reject(statsResult.reason),
      opponentPredictionsPromise,
      scheduleData
        ? generateSchedulePredictions(
            scheduleData.events,
            scheduleData.existingPredictions
          )
        : Promise.reject(
            scheduleRawResult.status === "rejected"
              ? scheduleRawResult.reason
              : new Error("schedule data unavailable")
          ),
      translateMissingFighterNames(
        [
          ...collectScheduleFighterNames(scheduleData?.events ?? []),
          ...collectRankingsFighterNames(latestRankings),
        ],
        namesKoDict
      ),
    ]);

  if (predictionsResult.status === "rejected") {
    console.error("Prediction generation failed:", predictionsResult.reason);
  }
  if (schedulePredResult.status === "rejected") {
    console.error("Schedule prediction failed:", schedulePredResult.reason);
  }
  if (namesKoResult.status === "rejected") {
    console.error("Fighter name translation failed:", namesKoResult.reason);
  }

  const newFighterNamesKo =
    namesKoResult.status === "fulfilled" ? namesKoResult.value : {};

  // 병렬로 돌던 확정 경기 감지 결과를 예측 데이터에 부착 (저장 전)
  let confirmedFightInfo: unknown = null;
  const confirmed = await confirmedFightPromise;
  if (confirmed && predictionsResult.status === "fulfilled") {
    predictionsResult.value.confirmedFight = confirmed;
    confirmedFightInfo = {
      opponent: confirmed.opponent.name.en,
      event: confirmed.event,
      date: confirmed.date,
      aiPrediction: Boolean(confirmed.aiPrediction),
    };
  }

  // Phase 3: AI 결과 DB 저장
  const [predSave, scheduleSave, namesKoSave] = await Promise.allSettled([
    predictionsResult.status === "fulfilled"
      ? supabase
          .from("opponent_predictions")
          .insert({ data: predictionsResult.value })
          .then(({ error }) => {
            if (error) throw error;
          })
      : Promise.reject(predictionsResult.reason),
    scheduleData && schedulePredResult.status === "fulfilled"
      ? supabase
          .from("ufc_schedule")
          .insert({
            data: {
              updatedAt: new Date().toISOString(),
              events: scheduleData.events,
              predictions: schedulePredResult.value,
            } satisfies UfcSchedule,
          })
          .then(({ error }) => {
            if (error) throw error;
          })
      : Promise.reject(
          scheduleRawResult.status === "rejected"
            ? scheduleRawResult.reason
            : schedulePredResult.status === "rejected"
              ? schedulePredResult.reason
              : new Error("schedule save skipped: unknown state")
        ),
    saveFighterNamesKo(newFighterNamesKo),
  ]);

  // Collect results
  // 전적 크롤이 비어도 응답은 success라 실패가 드러나지 않았다. 건수와 끊긴 단계를 남겨 Actions 로그에서 보이게 한다
  const crawledStats =
    statsResult.status === "fulfilled" ? statsResult.value : null;
  results.stats =
    statsSave.status === "fulfilled"
      ? {
          success: true,
          record: latestStats?.record,
          fightHistory: latestStats?.fightHistory.length ?? 0,
          fightHistoryCarriedOver: crawledStats?.fightHistoryCarriedOver,
          fightHistoryIssue: crawledStats?.fightHistoryIssue,
        }
      : { success: false, error: serializeError(statsSave.reason) };

  results.predictions =
    predSave.status === "fulfilled"
      ? {
          success: true,
          opponents:
            predictionsResult.status === "fulfilled"
              ? predictionsResult.value.opponents.length
              : 0,
          source: opponentsSource,
        }
      : { success: false, error: serializeError(predSave.reason) };

  results.schedule =
    scheduleSave.status === "fulfilled"
      ? {
          success: true,
          events: scheduleData?.events.length ?? 0,
          predictions:
            schedulePredResult.status === "fulfilled"
              ? schedulePredResult.value.length
              : 0,
        }
      : { success: false, error: serializeError(scheduleSave.reason) };

  results.fighterNamesKo =
    namesKoSave.status === "fulfilled"
      ? { success: true, added: Object.keys(newFighterNamesKo).length }
      : { success: false, error: serializeError(namesKoSave.reason) };

  // stale 표시만 하고 즉시 재생성하지 않음 → 페이지 워밍(재생성)은 크롤 함수의 60초 예산을
  // 잡아먹지 않도록 함수 밖(GitHub Actions "Warm pages" 스텝)에서 각 페이지를 별도 호출해 처리.
  // "/predictions"는 "/ko/predictions"로 rewrite되는 주소라 그대로 넘기면 한국어 페이지가 갱신되지 않는다. 파일 경로로 넘겨 두 언어를 함께 갱신한다
  revalidatePath("/[locale]", "page");
  revalidatePath("/[locale]/predictions", "page");
  revalidatePath("/[locale]/schedule", "page");

  const allSucceeded = Object.values(results).every(
    (r) => (r as { success: boolean }).success
  );

  return NextResponse.json(
    {
      success: allSucceeded,
      crawledAt: new Date().toISOString(),
      results,
      confirmedFight: confirmedFightInfo,
      stale: await findStaleTables(),
    },
    { status: allSucceeded ? 200 : 207 }
  );
}
