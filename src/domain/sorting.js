import { DomainError, ErrorCodes } from "./errors.js";

// MERGE SORT
//
// The idea (divide and conquer):
//   1. Split the list in half, again and again, until each piece has 0 or 1
//      items. A list of 0 or 1 items is already sorted.
//   2. Merge pairs of sorted pieces back together. Merging two SORTED lists is
//      easy: look at the front of each, take the smaller one, repeat.
//
//        [5, 2, 9, 1]
//        [5, 2]   [9, 1]          split
//        [5] [2]  [9] [1]         split
//        [2, 5]   [1, 9]          merge
//        [1, 2, 5, 9]             merge
//
// Cost: the list can be halved about log2(n) times, and each level of merging
// touches every item once. So the work is O(n log n). For 1,000,000 items
// that is about 20 million steps, where a simple "compare everything with
// everything" sort would need about 1,000,000,000,000.
//
// It also uses O(n) extra memory, because merging builds new arrays.
//
// STABLE means: items that compare as equal keep their ORIGINAL order.
// Example: events A then B both on 5 December. A stable sort by date leaves A
// before B. We get this by taking from the LEFT piece on a tie (see merge).
//
// This function never changes the array it is given. It always returns a NEW
// array, even for an empty list or a list of one.

/**
 * @param {Array} items    the list to sort (left untouched)
 * @param {(a, b) => number} compare
 *        negative if a belongs first, positive if b belongs first, 0 if equal
 * @returns {Array} a new, sorted array
 */
export function mergeSort(items, compare) {
  if (!Array.isArray(items)) {
    throw new DomainError(ErrorCodes.VALIDATION, "mergeSort needs an array");
  }
  if (typeof compare !== "function") {
    throw new DomainError(
      ErrorCodes.VALIDATION,
      "mergeSort needs a compare function",
    );
  }

  // Base case: 0 or 1 items are already in order. Return a COPY so the caller
  // never receives the same array object they passed in.
  if (items.length <= 1) {
    return [...items];
  }

  const middle = Math.floor(items.length / 2);
  const left = mergeSort(items.slice(0, middle), compare);
  const right = mergeSort(items.slice(middle), compare);
  return merge(left, right, compare);
}

// Combine two already-sorted arrays into one sorted array.
function merge(left, right, compare) {
  const result = [];
  let l = 0; // our place in `left`
  let r = 0; // our place in `right`

  while (l < left.length && r < right.length) {
    // Take from `right` ONLY when it is strictly smaller. On a tie we take
    // from `left`, and that single choice is what makes the sort stable.
    if (compare(left[l], right[r]) <= 0) {
      result.push(left[l]);
      l += 1;
    } else {
      result.push(right[r]);
      r += 1;
    }
  }

  // One side is used up. Whatever remains on the other side is already
  // sorted and larger than everything taken, so copy it across.
  while (l < left.length) {
    result.push(left[l]);
    l += 1;
  }
  while (r < right.length) {
    result.push(right[r]);
    r += 1;
  }

  return result;
}