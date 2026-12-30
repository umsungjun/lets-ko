import { createServerClient } from "@/lib/supabase/server";

const DAY_MS = 1000 * 60 * 60 * 24;
/** 크롤이 저장하는 테이블과 며칠까지 비어도 되는지. 하루 두 번 도는 크롤은 3일, 주간 랭킹은 10일 */
const MAX_AGE_DAYS = {
  fighter_stats: 3,
  opponent_predictions: 3,
  ufc_schedule: 3,
  ufc_rankings: 10,
} as const;

/**
 * @description 저장이 며칠째 끊긴 자료를 찾는다. 부분 실패는 경고로만 지나가 몇 달 동안 아무도 몰랐으므로 GitHub Actions가 이 목록을 보고 실패로 끝낸다.
 * @returns 끊긴 자료 설명 (예: "opponent_predictions 4일째 저장 안 됨"). 없으면 빈 배열
 */
export const findStaleTables = async (): Promise<string[]> => {
  const supabase = createServerClient();
  const checks = await Promise.all(
    Object.entries(MAX_AGE_DAYS).map(async ([table, maxDays]) => {
      const { data, error } = await supabase
        .from(table)
        .select("crawled_at")
        .order("crawled_at", { ascending: false })
        .limit(1)
        .single();
      if (error || !data?.crawled_at) return `${table} 저장 시각을 읽지 못함`;
      const days = (Date.now() - new Date(data.crawled_at).getTime()) / DAY_MS;
      return days > maxDays
        ? `${table} ${Math.floor(days)}일째 저장 안 됨`
        : null;
    })
  );
  return checks.filter((message): message is string => message !== null);
};
