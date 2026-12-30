import cachedStats from "@/data/cached-stats.json";
import { completeFightHistory } from "@/lib/fight-history";
import { isSameFighterName } from "@/lib/fighter-name-utils";
import type { FightHistoryEntry } from "@/types/fighter";

import assert from "node:assert/strict";
import { test } from "node:test";

const crawled = (
  date: string,
  opponent: string,
  result: FightHistoryEntry["result"] = "win"
): FightHistoryEntry => ({
  date,
  opponent,
  result,
  event: "",
  method: "Decision - Unanimous",
  round: 3,
  time: "5:00",
});

test("손으로 확인한 전적이 전적 숫자와 맞는다", () => {
  const { wins, losses, draws } = cachedStats.record;
  const count = (result: string) =>
    cachedStats.fightHistory.filter((fight) => fight.result === result).length;
  assert.deepEqual(
    [count("win"), count("loss"), count("draw")],
    [wins, losses, draws]
  );
});

test("크롤이 세 경기만 읽어도 전체 전적과 대회명을 채운다", () => {
  const history = completeFightHistory([
    crawled("Nov. 7, 2026", "Wellington Turman"),
    crawled("July 18, 2026", "Jean-Paul Lebosnoyani", "loss"),
    crawled("Nov. 1, 2025", "Phillip Rowe"),
  ]);
  assert.equal(history.length, cachedStats.fightHistory.length);
  assert.equal(history[0].event, "UFC Fight Night: Bonfim vs Brady");
  // 크롤한 경기는 크롤한 값이 남는다
  assert.equal(history[0].method, "Decision - Unanimous");
  assert.equal(history[3].opponent, "Oban Elliott");
  assert.equal(history.at(-1)?.opponent, "Nosherwan Khanzada");
});

test("새 경기는 맨 앞에 온다", () => {
  const history = completeFightHistory([crawled("March 6, 2027", "New Rival")]);
  assert.equal(history.length, cachedStats.fightHistory.length + 1);
  assert.equal(history[0].opponent, "New Rival");
  assert.equal(history[0].event, "");
});

test("전적을 하나도 못 읽으면 확인한 전적만 돌려준다", () => {
  assert.deepEqual(completeFightHistory([]), cachedStats.fightHistory);
});

test("출처마다 다른 이름 표기를 같은 선수로 본다", () => {
  assert.ok(isSameFighterName("Phil Rowe", "Philip Rowe"));
  assert.ok(isSameFighterName("Khaos Williams", "Kalinn Williams"));
  assert.ok(!isSameFighterName("Danny Barlow", "Neil Magny"));
});
