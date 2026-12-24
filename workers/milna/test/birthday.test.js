import assert from "node:assert/strict";
import { test } from "node:test";
import { ageAt, birthday, gradeAt, schoolGrade, schoolYearAt } from "../.build/test/domain/birthday.mjs";
import { classroomAt } from "../.build/test/config/shared-plan.mjs";
import { birthdays } from "../.build/test/config/family.mjs";
import { worldTime, daySeconds } from "../.build/test/domain/time.mjs";

// World time 0 is the first day of 2460 at JST midnight; count days from there.
const day = days => worldTime(days * daySeconds);

test("an age goes up on the birthday itself", () => {
  // 2460 starts at world day 0. The 22nd of the second month is day 30 + 21.
  const birth = birthday(2452, 2, 22);
  assert.equal(ageAt(birth, day(50)), 7);
  assert.equal(ageAt(birth, day(51)), 8);
  // 2461 begins after 2460's 365 days.
  assert.equal(ageAt(birth, day(365 + 50)), 8);
  assert.equal(ageAt(birth, day(365 + 51)), 9);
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
  assert.deepEqual(ages, { milna: 8, arno: 36, tirena: 34, nol: 4, elna: 65, rine: 8, reno: 8, fia: 9 });
  const grades = Object.fromEntries(["milna", "rine", "reno", "fia", "nol"].map(name => [name, gradeAt(birthdays[name], yearEnd)]));
  assert.deepEqual(grades, { milna: 2, rine: 2, reno: 2, fia: 3, nol: 0 });
});

test("Milna's birthday agrees with her memories", () => {
  const { milna, nol } = birthdays;
  // World time cannot go before 2460, so compare a whole number of years later.
  // She first went to school in the spring when she was six: in 2460 she is seven and in the second grade.
  const schoolStart = day(90);
  assert.equal(schoolYearAt(schoolStart), 2460);
  assert.equal(gradeAt(milna, schoolStart), 2);
  assert.equal(ageAt(milna, schoolStart), 7);
  // Nol was born when she was four: on his fourth birthday she is eight.
  const nolBirthday = day((nol.month - 1) * 30 + nol.day - 1);
  assert.equal(ageAt(nol, nolBirthday), 4);
  assert.equal(ageAt(milna, nolBirthday), 8);
});

test("a grade goes up on the first day of the school year", () => {
  const milna = birthdays.milna;
  // The 30th of the third month of 2461 is day 365 + 89; the school year starts the next day.
  assert.equal(gradeAt(milna, day(365 + 89)), 2);
  assert.equal(gradeAt(milna, day(365 + 90)), 3);
  // The year-end days stay in the school year that began in the fourth month.
  assert.equal(schoolYearAt(day(362)), 2460);
  // A child born on the first day of the school year starts school at six that day.
  assert.equal(gradeAt(birthday(2453, 4, 1), day(90)), 2);
  assert.equal(gradeAt(birthday(2453, 4, 2), day(90)), 1);
});

test("invalid birthdays and times before birth are rejected", () => {
  assert.throws(() => birthday(2450, 13, 1), RangeError);
  assert.throws(() => birthday(2450, 1, 31), RangeError);
  assert.throws(() => ageAt(birthday(2461, 1, 1), day(0)), RangeError);
});

test("grades count through each school in turn", () => {
  assert.deepEqual(schoolGrade(2), { school: "初等学校", grade: 2 });
  assert.deepEqual(schoolGrade(6), { school: "初等学校", grade: 6 });
  assert.deepEqual(schoolGrade(7), { school: "中等学校", grade: 1 });
  assert.deepEqual(schoolGrade(10), { school: "高等学校", grade: 1 });
  assert.deepEqual(schoolGrade(16), { school: "大学校", grade: 4 });
  assert.equal(schoolGrade(0), undefined);
  assert.equal(schoolGrade(17), undefined);
});

test("Milna goes to the classroom for her grade", () => {
  // 2460 school year: second grade on the first floor.
  assert.equal(classroomAt(day(100)), "school-1f/grade-2");
  // 2461 school year from the first day of the fourth month.
  assert.equal(classroomAt(day(365 + 89)), "school-1f/grade-2");
  assert.equal(classroomAt(day(365 + 90)), "school-1f/grade-3");
  // 2462: fourth grade moves upstairs.
  assert.equal(classroomAt(day(365 * 2 + 1 + 90)), "school-2f/grade-4");
});
