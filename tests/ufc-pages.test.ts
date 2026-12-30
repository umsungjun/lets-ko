import { parseUfcAthlete } from "@/lib/crawl/ufc-athlete-scraper";
import { parseResultCards } from "@/lib/crawl/ufc-crawler";

import assert from "node:assert/strict";
import { test } from "node:test";

// ufc.com은 한국에서 403이라 실제 페이지를 떠 올 수 없다. 운영에서 돌고 있는 셀렉터로 만든 견본이다
const field = (label: string, text: string) =>
  `<div class="c-bio__field"><div class="c-bio__label">${label}</div><div class="c-bio__text">${text}</div></div>`;

test("선수 페이지의 치수를 cm와 kg으로 바꾼다", () => {
  const athlete = parseUfcAthlete(`
    <div class="hero-profile__image-wrap"><img src="https://ufc.com/images/MAGNY_NEIL_L_12-13.png"></div>
    ${field("Status", "Active")}
    ${field("Height", "75.00")}
    ${field("Weight", "170.50")}
    ${field("Reach", "80.00")}`);
  assert.deepEqual(athlete, {
    imageUrl: "https://ufc.com/images/MAGNY_NEIL_L_12-13.png",
    height: "190.5cm",
    weight: "77.3kg",
    reach: "203.2cm",
    isInactive: false,
  });
});

test("비어 있거나 말이 안 되는 치수는 지어내지 않고 비운다", () => {
  const athlete = parseUfcAthlete(`
    ${field("Status", "Not Fighting")}
    ${field("Height", "0.00")}
    ${field("Reach", "")}`);
  assert.equal(athlete.imageUrl, "/images/fighter-placeholder.png");
  assert.equal(athlete.height, undefined);
  assert.equal(athlete.weight, undefined);
  assert.equal(athlete.reach, undefined);
  assert.equal(athlete.isInactive, true);
});

const corner = (side: "red" | "blue", slug: string, image: string, won = "") =>
  `<div class="c-card-event--athlete-results__${side}-image ${won}">
     <a href="https://www.ufc.com/athlete/${slug}"><img src="https://ufc.com/images/${image}"></a>
   </div>`;
const card = (corners: string, surname: string, slug: string) =>
  `<article class="c-card-event--athlete-results">
     ${corners}
     <h3 class="c-card-event--athlete-results__headline">
       <a href="https://www.ufc.com/athlete/seokhyeon-ko">Ko</a> vs <a href="https://www.ufc.com/athlete/${slug}">${surname}</a>
     </h3>
     <div class="c-card-event--athlete-results__date">Nov. 1, 2025</div>
     <div class="c-card-event--athlete-results__result"><div class="c-card-event--athlete-results__result-label">Round</div><div class="c-card-event--athlete-results__result-text">3</div></div>
     <div class="c-card-event--athlete-results__result"><div class="c-card-event--athlete-results__result-label">Time</div><div class="c-card-event--athlete-results__result-text">5:00</div></div>
     <div class="c-card-event--athlete-results__result"><div class="c-card-event--athlete-results__result-label">Method</div><div class="c-card-event--athlete-results__result-text">Decision - Unanimous</div></div>
   </article>`;

test("경기 카드에서 고석현 쪽 결과와 상대 이름을 읽는다", () => {
  const { fights, total, skipped, unnamed } = parseResultCards(
    card(
      corner("red", "seokhyeon-ko", "KO_SEOKHYEON_L_11-01.png", "win") +
        corner("blue", "phil-rowe", "ROWE_PHILLIP_R_11-01.png"),
      "Rowe",
      "phil-rowe"
    ) +
      card(
        corner(
          "red",
          "jean-paul-lebosnoyani",
          "LEBOSNOYANI_JEAN-PAUL_L_07-18.png",
          "win"
        ) + corner("blue", "seokhyeon-ko", "KO_SEOKHYEON_R_07-18.png", "loss"),
        "Lebosnoyani",
        "jean-paul-lebosnoyani"
      )
  );
  assert.deepEqual([total, skipped, unnamed], [2, 0, 0]);
  assert.deepEqual(fights[0], {
    date: "Nov. 1, 2025",
    event: "",
    opponent: "Phillip Rowe",
    result: "win",
    method: "Decision - Unanimous",
    round: 3,
    time: "5:00",
  });
  assert.equal(fights[1].opponent, "Jean-Paul Lebosnoyani");
  assert.equal(fights[1].result, "loss");
});

test("고석현 쪽을 못 찾은 카드는 승패를 지어내지 않고 버린다", () => {
  const { fights, skipped } = parseResultCards(
    card(
      corner("red", "somebody", "BODY_SOME_L_11-01.png", "win") +
        corner("blue", "phil-rowe", "ROWE_PHILLIP_R_11-01.png"),
      "Rowe",
      "phil-rowe"
    )
  );
  assert.equal(fights.length, 0);
  assert.equal(skipped, 1);
  assert.equal(parseResultCards("").total, 0);
});
