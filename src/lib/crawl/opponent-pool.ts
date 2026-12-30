import { isSameFighterName } from "@/lib/fighter-name-utils";
import type { NewsArticle } from "@/lib/news";
import type { FightMatrixFighter, OpponentCandidate } from "@/types/prediction";

import { KO_FIGHTMATRIX_ID } from "./fightmatrix-crawler";

/** AI에게 보여 줄 명단 크기. 순위가 가까운 순서로 채운다 */
const POOL_SIZE = 12;
/** 이 기간 안에 UFC에서 뛴 선수만 현역으로 본다 */
const ACTIVE_DAYS = 365;
const DAY_MS = 1000 * 60 * 60 * 24;

interface PoolContext {
  koRank: number;
  /** 맞붙은 상대의 FightMatrix 번호 */
  facedIds: string[];
  /** 맞붙은 상대와 직전 확정 상대의 이름. 번호를 못 읽은 날에도 빠지게 한다 */
  excludedNames: string[];
  /** 고석현 기사. 최근 경기 뒤에 나온 것만 쓴다 */
  articles: NewsArticle[];
  /** 고석현 최근 경기일 "YYYY-MM-DD" */
  lastFightDate?: string;
  /** 영문명을 한국어명으로 바꾸는 사전 */
  toKoreanName: (name: string) => string | undefined;
  now?: Date;
}

/**
 * @description 순위표에서 고석현과 다음에 붙을 수 있는 UFC 선수만 추려 명단을 만든다.
 * 최근 1년 안에 UFC에서 뛰었고, 맞붙은 적이 없고, 같은 체육관이 아니고, 다음 경기가 잡혀 있지 않은 선수를 순위가 가까운 순서로 고른다.
 * 최근 경기 뒤 기사 제목에 이름이 나온 선수(지목한 상대)는 경기가 잡혀 있거나 순위가 멀어도 넣는다.
 * @param fighters - 순위표 선수 목록 (고석현 포함)
 * @param context - 제외할 상대·기사·이름 사전
 * @returns 순위 오름차순 명단. 붙을 만한 선수가 없으면 빈 배열
 */
export const buildOpponentPool = (
  fighters: FightMatrixFighter[],
  {
    koRank,
    facedIds,
    excludedNames,
    articles,
    lastFightDate,
    toKoreanName,
    now = new Date(),
  }: PoolContext
): OpponentCandidate[] => {
  const koGym = fighters.find((f) => f.id === KO_FIGHTMATRIX_ID)?.gym;
  const since = lastFightDate ? new Date(lastFightDate).getTime() : 0;
  const headlines = articles
    .filter((article) => new Date(article.pubDate).getTime() > since)
    .map((article) => article.title);

  // 기사 제목은 성만 쓰는 일이 많다("다음 제물은 베테랑 매그니"). 두 글자 성은 다른 말과 겹쳐 전체 이름으로만 찾는다
  const findHeadline = (name: string): string | undefined => {
    const korean = toKoreanName(name);
    if (!korean) return undefined;
    const surname = korean.split(" ").at(-1) ?? korean;
    const needle = surname.length >= 3 ? surname : korean;
    return headlines.find((title) => title.includes(needle));
  };

  const isAvailable = (fighter: FightMatrixFighter): boolean => {
    if (fighter.id === KO_FIGHTMATRIX_ID) return false;
    if (facedIds.includes(fighter.id)) return false;
    if (excludedNames.some((name) => isSameFighterName(name, fighter.name)))
      return false;
    if (koGym && fighter.gym === koGym) return false;
    if (fighter.lastFight?.org !== "UFC") return false;
    const idleDays =
      (now.getTime() - new Date(fighter.lastFight.date).getTime()) / DAY_MS;
    return idleDays <= ACTIVE_DAYS;
  };

  return fighters
    .filter(isAvailable)
    .map((fighter) => ({ ...fighter, headline: findHeadline(fighter.name) }))
    .filter((fighter) => fighter.headline || !fighter.nextFight)
    .sort(
      (a, b) =>
        Number(!!b.headline) - Number(!!a.headline) ||
        Math.abs(a.rank - koRank) - Math.abs(b.rank - koRank)
    )
    .slice(0, POOL_SIZE)
    .sort((a, b) => a.rank - b.rank);
};
