import { useTranslations } from "next-intl";

import type { FightHistoryEntry } from "@/types/fighter";

interface FightResultBadgeProps {
  /** 경기 결과. 무승부와 무효도 있다 */
  result: FightHistoryEntry["result"];
  /** 크기·글자 클래스. 쓰는 자리마다 다르다 */
  className: string;
}

const RESULT_STYLE: Record<FightHistoryEntry["result"], string> = {
  win: "bg-win",
  loss: "bg-loss",
  draw: "bg-muted",
  nc: "bg-muted",
};

/**
 * @description 승·패·무·무효 배지. 메인 전적 표와 예측 페이지의 직전 경기 카드 공용.
 * @param props.result - 경기 결과
 * @param props.className - 크기·글자 클래스
 */
export default function FightResultBadge({
  result,
  className,
}: FightResultBadgeProps) {
  const t = useTranslations("common.fightResult");
  return (
    <span
      className={`inline-flex items-center justify-center text-white ${RESULT_STYLE[result]} ${className}`}
    >
      {t(result)}
    </span>
  );
}
