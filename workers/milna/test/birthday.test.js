import assert from "node:assert/strict";
import { test } from "node:test";
import { ageAt, birthday } from "../.build/test/domain/birthday.mjs";
import { birthdays } from "../.build/test/config/family.mjs";
import { worldTime, daySeconds } from "../.build/test/domain/time.mjs";

// World time 0 is the first day of 2460 at JST midnight; count days from there.
const day = days => worldTime(days * daySeconds);

test("an age goes up on the birthday itself", () => {
  // 2460 starts at world day 0. The 22nd of the second month is day 30 + 21.
  const milna = birthday(2452, 2, 22);
  assert.equal(ageAt(milna, day(50)), 7);
  assert.equal(ageAt(milna, day(51)), 8);
  // 2461 begins after 2460's 365 days.
  assert.equal(ageAt(milna, day(365 + 50)), 8);
  assert.equal(ageAt(milna, day(365 + 51)), 9);
});

test("the year-end days come after every birthday of the year", () => {
  const late = birthday(2450, 12, 30);
  assert.equal(ageAt(late, day(359)), 10);
  assert.equal(ageAt(late, day(360)), 10);
  assert.equal(ageAt(late, day(364)), 10);
  assert.equal(ageAt(late, day(365)), 10);
});

test("the family has the agreed ages at the end of 2460", () => {
  const yearEnd = day(357);
  const ages = Object.fromEntries(Object.entries(birthdays).map(([name, birth]) => [name, ageAt(birth, yearEnd)]));
  assert.deepEqual(ages, { milna: 8, arno: 36, tirena: 34, nol: 4, elna: 65 });
});

test("invalid birthdays and times before birth are rejected", () => {
  assert.throws(() => birthday(2450, 13, 1), RangeError);
  assert.throws(() => birthday(2450, 1, 31), RangeError);
  assert.throws(() => ageAt(birthday(2461, 1, 1), day(0)), RangeError);
});
