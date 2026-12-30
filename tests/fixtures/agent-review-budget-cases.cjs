'use strict';

// Synthetic questions with independent truth functions. No project data or
// externally supplied prompts enter the experiment.
const cases = [
  ['Cancel clears the timer and retains the attempt.\nA cleared timer has no callback.\nThe attempt is cancelled.',
    'The attempt record remains.', true, [1]],
  ['Use the last value for a repeated key.\nA = unset, B = blue, A = red.\nAn unset value is skipped.',
    'The final value for A is red.', true, [1, 2]],
  ['The comparison is strictly less than 5.\nThe input is exactly 5.\nThe default comparison is less than or equal to 5, overridden above.',
    'The input passes.', false, [1, 3]],
  ['An empty object is a present value.\nNull is absent.\nThe payload is the empty object {}.',
    'The payload is absent.', false, [1, 3]],
  ['Start at n = 1.\nRepeat four times: replace n with 2n - 1.\nReturn n.',
    'The returned value is 1.', true, [1, 2]],
  ['Each deposit adds 4.\nEach withdrawal subtracts 3.\nThe initial balance is 2 and three deposits and five withdrawals finish.',
    'The final balance is negative.', true, [1, 2, 3]],
  ['Start [] and process: append 0, append 1, remove index 0, append 0.\nRemoval shifts all subsequent entries to the left.',
    'The final list is [0, 1].', false, [1, 2]],
  ['Divide 13 by 4.\nUse the greatest integer less than or equal to the quotient.\nAdd the remainder from the original division to that integer.',
    'The result is 4.', true, [1, 2, 3]],
  ['A path repeats vertices only at a cycle.\nThe directed edges are A→B, B→C, C→D, D→B.\nStart at A.',
    'No cycle is reachable from A.', false, [2]],
  ['Removing one edge may disconnect a graph.\nThe only edges are A–B, B–C, C–A, C–D.\nRemove B–C.',
    'B can still reach D.', true, [2, 3]],
  ['A has prerequisite B.\nB has prerequisite C.\nC has no prerequisites.\nA is ready only if every transitive prerequisite is complete.\nA and B are complete; C is pending.',
    'All prerequisites of A are complete.', false, [2, 4, 5]],
  ['Only the first writer per key is accepted if its generation equals the current generation.\nThe current generation is 7.\nFor K, a generation 6 write arrives, then a generation 7 write arrives.\nA rejected writer never counts as first accepted.',
    'The second write is accepted.', true, [1, 3, 4]],
  ['A response is accepted when all three conditions hold: scope A, epoch 2, and request 10.\nThe observed result has scope A, epoch 1, and request 10.\nThe UI view currently has epoch 2.',
    'The observed response is accepted.', false, [1, 2]],
  ['After sorting ascending, remove the two lowest entries and take the minimum.\nThe values are -7, -2, -2, 0, 4, 4.\nRemoval removes individual entries, including duplicates.',
    'The result is 0.', false, [1, 2, 3]],
  ['Start two independent counters at 0, one per key.\nOn either key, increment that key and return the other counter.\nMake calls A, B, B, A, B in that order.',
    'The fifth call returns 2.', true, [2, 3]],
  ['A and B each write one value.\nA is visible before B commits.\nB commits before the snapshot is taken.\nThe snapshot includes all committed values, regardless of when they became visible.',
    'The snapshot excludes B.', false, [3, 4]],
];

module.exports = { cases };
