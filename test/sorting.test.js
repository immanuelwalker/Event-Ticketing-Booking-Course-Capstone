import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeSort } from "../src/domain/sorting.js";
import { DomainError } from "../src/domain/errors.js";

const ascending = (a, b) => a - b;

test("sorts numbers into ascending order", () => {
  assert.deepEqual(mergeSort([5, 2, 9, 1, 5, 6], ascending), [1, 2, 5, 5, 6, 9]);
});

test("sorts with a custom compare (descending)", () => {
  assert.deepEqual(mergeSort([5, 2, 9, 1], (a, b) => b - a), [9, 5, 2, 1]);
});

test("EDGE CASE: an empty list returns a new empty list", () => {
  const input = [];
  const result = mergeSort(input, ascending);
  assert.deepEqual(result, []);
  assert.notEqual(result, input);
});

test("EDGE CASE: a list of one returns a new list, not the same object", () => {
  const input = [42];
  const result = mergeSort(input, ascending);
  assert.deepEqual(result, [42]);
  assert.notEqual(result, input);
});

test("handles already-sorted, reversed and all-equal lists", () => {
  assert.deepEqual(mergeSort([1, 2, 3, 4], ascending), [1, 2, 3, 4]);
  assert.deepEqual(mergeSort([4, 3, 2, 1], ascending), [1, 2, 3, 4]);
  assert.deepEqual(mergeSort([7, 7, 7], ascending), [7, 7, 7]);
});

test("EDGE CASE: never modifies the array it is given", () => {
  const input = Object.freeze([3, 1, 2]); // writing to a frozen array throws
  const result = mergeSort(input, ascending);
  assert.deepEqual(result, [1, 2, 3]);
  assert.deepEqual([...input], [3, 1, 2]);
});

test("EDGE CASE: it is STABLE, equal items keep their original order", () => {
  // Sort by `day` only. Within the same day, the order must stay A, B, C...
  const events = [
    { day: 2, name: "A" },
    { day: 1, name: "B" },
    { day: 2, name: "C" },
    { day: 1, name: "D" },
    { day: 2, name: "E" },
    { day: 1, name: "F" },
  ];
  const sorted = mergeSort(events, (a, b) => a.day - b.day);
  assert.deepEqual(
    sorted.map((e) => e.name),
    ["B", "D", "F", "A", "C", "E"],
  );
});

test("gives the same answer as the built-in sort on 1,000 random numbers", () => {
  const numbers = Array.from({ length: 1000 }, () =>
    Math.floor(Math.random() * 200),
  );
  const expected = [...numbers].sort(ascending); // the built-in is fine in a TEST
  assert.deepEqual(mergeSort(numbers, ascending), expected);
});

test("rejects a non-array or a missing compare function with VALIDATION", () => {
  for (const bad of [
    () => mergeSort("nope", ascending),
    () => mergeSort([1, 2], undefined),
    () => mergeSort(null, ascending),
  ]) {
    assert.throws(bad, (error) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "VALIDATION");
      return true;
    });
  }
});

test("RULE CHECK: our code never calls the built-in sort method", () => {
  // The brief says to write the merge sort ourselves. This test scans the
  // source files and fails if someone slips the built-in sort back in.
  for (const file of ["sorting.js", "eventSearch.js"]) {
    const source = readFileSync(
      new URL(`../src/domain/${file}`, import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(source, /\.sort\s*\(/, `${file} must not call .sort(`);
  }
});