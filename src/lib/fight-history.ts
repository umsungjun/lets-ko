import cachedStats from "@/data/cached-stats.json";
import { toCalendarDate } from "@/lib/date-utils";
import { isSameFighterName } from "@/lib/fighter-name-utils";
import type { FightHistoryEntry } from "@/types/fighter";

const DAY_MS = 1000 * 60 * 60 * 24;
/** 손으로 확인한 프로 전체 전적. 대회명도 여기에만 있다 */
const KNOWN_FIGHTS = cachedStats.fightHistory as FightHistoryEntry[];

// 날짜는 출처에 따라 현지와 한국이 하루 어긋난다
const isSameFight = (a: FightHistoryEntry, b: FightHistoryEntry): boolean => {
  const [x, y] = [a, b].map((fight) => toCalendarDate(fight.date));
  if (!x || !y || !isSameFighterName(a.opponent, b.opponent)) return false;
  return Math.abs(new Date(x).getTime() - new Date(y).getTime()) <= 2 * DAY_MS;
};

/**
 * @description 크롤한 전적에 빠진 옛 경기와 대회명을 손으로 확인한 전적에서 채운다.
 * UFC 선수 페이지는 최근 세 경기만 내보내 UFC 데뷔 승리와 그 전 경기가 화면에서 빠져 있었다(2026-12).
 * @param crawled - 크롤한 전적. 비어 있으면 확인한 전적만 돌려준다
 * @returns 최근 경기가 먼저 오는 전체 전적
 */
export const completeFightHistory = (
  crawled: FightHistoryEntry[] = []
): FightHistoryEntry[] => {
  const named = crawled.map((fight) => ({
    ...fight,
    event:
      fight.event ||
      (KNOWN_FIGHTS.find((known) => isSameFight(known, fight))?.event ?? ""),
  }));
  const missing = KNOWN_FIGHTS.filter(
    (known) => !crawled.some((fight) => isSameFight(known, fight))
  );
  const sortKey = (fight: FightHistoryEntry) =>
    toCalendarDate(fight.date) ?? "9999";
  return [...named, ...missing].sort((a, b) =>
    sortKey(b).localeCompare(sortKey(a))
  );
};
