import { toCalendarDate } from "@/lib/date-utils";
import type { OpponentPrediction, PredictionData } from "@/types/prediction";

/**
 * @description 순위표에서 고른 후보만 남긴다. 크롤과 화면 로더가 DB 행을 읽을 때 거친다.
 * 표시가 없는 2026년 행은 순위표 크롤이 빈 채로 AI가 기억에서 지어낸 후보다. 은퇴한 선수와 다른 체급 선수가 실제 순위처럼 나갔다.
 * @param data - DB에서 읽은 예측 데이터
 * @returns 출처 표시가 없으면 후보를 비운 데이터
 */
export const keepRankedCandidates = (data: PredictionData): PredictionData =>
  data.candidatePool ? data : { ...data, opponents: [] };

/**
 * @description 후보 중 한 명이라도 실제 UFC 사진을 가졌는지 판정한다. 사진을 전부 못 가져온 후보는 크롤이 이어 쓰지 않고 다시 만든다.
 * @param opponents - AI 상대 후보
 * @returns 실제 사진이 하나라도 있으면 true
 */
export const hasRealOpponentImage = (
  opponents: OpponentPrediction[] | undefined
): boolean =>
  (opponents ?? []).some(
    (o) => o.imageUrl && !o.imageUrl.includes("placeholder")
  );

/**
 * @description 상대 후보가 고석현의 최근 경기 이후에 만들어졌는지 판정한다. 크롤의 후보 재사용과 확정 전 후보 표시가 공유한다.
 * 경기 당일 생성분은 결과를 몰랐을 수 있어 이전 것으로 본다.
 * @param data - 후보 생성 시각과 최근 경기일
 * @returns 최근 경기 다음 날 이후 생성이면 true. 최근 경기일이 없거나 읽을 수 없으면 true
 */
export const isGeneratedAfterLastFight = (
  data: Pick<PredictionData, "generatedAt" | "lastFightDate">
): boolean => {
  // 옛 행의 경기일은 "Nov. 7, 2026" 같은 크롤 원문이라 그대로 비교하면 항상 거짓이 된다(2026-11 로컬 크롤에서 확인)
  const fightDay = toCalendarDate(data.lastFightDate);
  if (!fightDay) return true;
  return data.generatedAt.slice(0, 10) > fightDay;
};
