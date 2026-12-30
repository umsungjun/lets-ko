import {
  KO_FIGHTMATRIX_ID,
  findRankedFighter,
  parseFightMatrixRankings,
  parseKoProfile,
} from "@/lib/crawl/fightmatrix-crawler";
import { buildOpponentPool } from "@/lib/crawl/opponent-pool";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const fighters = parseFightMatrixRankings(fixture("fightmatrix-rankings.html"));
const NAMES_KO: Record<string, string> = {
  "Neil Magny": "닐 매그니",
  "Max Griffin": "맥스 그리핀",
};
const article = (title: string, pubDate: string) => ({
  title,
  pubDate,
  link: "",
  source: "",
});
const pool = (articles: ReturnType<typeof article>[] = []) =>
  buildOpponentPool(fighters, {
    koRank: 57,
    facedIds: ["171410"],
    // 프로필 번호를 못 읽은 날에는 이름으로 뺀다. UFC는 Phil, 순위표는 Philip으로 적는다
    excludedNames: ["Phil Rowe"],
    articles,
    lastFightDate: "2026-11-07",
    toKoreanName: (name) => NAMES_KO[name],
    now: new Date("2026-12-31T00:00:00Z"),
  }).map(({ name }) => name);

test("순위표 한 줄에서 순위·전적·나이·소속·다음 경기를 읽는다", () => {
  assert.equal(fighters.length, 11);

  const ko = fighters.find(({ id }) => id === KO_FIGHTMATRIX_ID);
  assert.deepEqual(ko, {
    id: "185137",
    name: "Seok Hyeon Ko",
    rank: 57,
    record: { wins: 14, losses: 3, draws: 0 },
    age: 33,
    country: "South Korea",
    gym: "Havas MMA",
    recentResults: ["W", "W", "W", "L", "W"],
    lastFight: {
      date: "2026-11-07",
      org: "UFC",
      opponent: "Wellington Turman",
    },
    nextFight: undefined,
  });

  const magny = findRankedFighter(fighters, "neil  magny");
  assert.equal(magny?.rank, 24);
  assert.deepEqual(magny?.nextFight, {
    date: "2027-01-23",
    org: "UFC",
    opponent: "Daniil Donchenko",
  });
  // 나이가 없는 선수도 있다
  assert.equal(
    findRankedFighter(fighters, "Magomedkamil Malikov")?.age,
    undefined
  );
});

test("순위표가 아니면 빈 목록을 준다", () => {
  assert.deepEqual(parseFightMatrixRankings("<html>점검 중</html>"), []);
});

test("프로필에서 순위와 맞붙은 상대를 읽는다", () => {
  const { ranking, facedIds } = parseKoProfile(fixture("fightmatrix-ko.html"));
  assert.equal(ranking?.rank, 57);
  assert.equal(ranking?.division, "Welterweight");
  assert.deepEqual(facedIds, ["127057", "171410", "108165"]);
});

test("지금 붙을 수 있는 UFC 선수만 명단에 남긴다", () => {
  // 빠지는 선수: 경기가 잡힌 Magny·Soldic·Patterson, 붙어 본 Lebosnoyani·Rowe, 1년 넘게 쉰 Dalby, 다른 단체의 Yamauchi·Malikov
  assert.deepEqual(pool(), ["Max Griffin", "Punahele Soriano"]);
});

test("최근 경기 뒤에 지목한 상대는 경기가 잡혀 있어도 명단에 넣는다", () => {
  const calledOut = "고석현 다음 제물은 베테랑 매그니";
  assert.deepEqual(
    pool([article(calledOut, "Mon, 09 Nov 2026 03:00:00 GMT")]),
    ["Neil Magny", "Max Griffin", "Punahele Soriano"]
  );
  // 최근 경기 전에 나온 기사는 지난 이야기다
  assert.deepEqual(
    pool([article(calledOut, "Sun, 01 Nov 2026 03:00:00 GMT")]),
    ["Max Griffin", "Punahele Soriano"]
  );
});
