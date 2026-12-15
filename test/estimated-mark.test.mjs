import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null };
const { displayMark, markKind, estimatedMark } = await import('../frontend/js/ta-client.js');

// French from the bug report: "Please see teacher" on TeachAssist, but marked
// work is listed. Each category is averaged, then the categories.
const french = {
  code: 'FIF2DF', currentMark: null, midterm: null,
  evaluations: [
    { name: 'écoute', percent: 63.6, weight: 1, strands: [{ category: 'Knowledge/Understanding', percent: 63.6, weight: 1 }] },
    { name: 'Lecture', percent: 100, weight: 1, strands: [{ category: 'Knowledge/Understanding', percent: 100, weight: 1 }] },
    { name: 'grammaire', percent: 43.9, weight: 1, strands: [{ category: 'Application', percent: 43.9, weight: 1 }] },
    { name: 'écriture', percent: 68, weight: 1, strands: [{ category: 'Communication', percent: 68, weight: 1 }] },
  ],
};

test('a hidden mark is estimated from the marked work', () => {
  // K = (63.6 + 100) / 2 = 81.8; A = 43.9; C = 68 → (81.8 + 43.9 + 68) / 3
  assert.equal(estimatedMark(french), 64.6);
  assert.equal(displayMark(french), 64.6);
  assert.equal(markKind(french), 'estimate');
});

test('a real TeachAssist mark always wins over the estimate', () => {
  assert.equal(displayMark({ ...french, currentMark: 81 }), 81);
  assert.equal(markKind({ ...french, currentMark: 81 }), 'current');
});

test('posted assignments beat a midterm, category summary rows do not', () => {
  assert.equal(displayMark({ ...french, midterm: 87 }), 64.6);
  assert.equal(markKind({ ...french, midterm: 87 }), 'estimate');
  const summary = { midterm: 87, evaluations: [
    { name: 'Knowledge/Understanding', category: 'Knowledge/Understanding', percent: 88, weight: 20 },
    { name: 'Final/Culminating', category: 'Final/Culminating', percent: 0, weight: 30 },
  ] };
  assert.equal(displayMark(summary), 87, 'a 0% final that has not happened must not sink the mark');
  assert.equal(markKind(summary), 'midterm');
});

test('no marked work means no estimate', () => {
  assert.equal(estimatedMark({ evaluations: [] }), null);
  assert.equal(markKind({ currentMark: null, evaluations: [] }), '');
});

test('formative (weight 0) work only counts when nothing else is weighted', () => {
  const c = { evaluations: [
    { percent: 90, weight: 2, category: 'C2' },
    { percent: 40, weight: 0, category: 'C2' },
  ] };
  assert.equal(estimatedMark(c), 90);
});

test('French with weights from TeachAssist: only the weighted mini-test counts', () => {
  const s = (category, percent, weight) => ({ category, percent, weight });
  const c = { currentMark: null, evaluations: [
    { name: 'écoute', strands: [s('Knowledge/Understanding', 63.6, 0)] },
    { name: 'Lecture', strands: [s('Knowledge/Understanding', 100, 0)] },
    { name: 'grammaire', strands: [s('Application', 43.9, 0)] },
    { name: 'écriture', strands: [s('Communication', 68, 0)] },
    { name: 'mini-test 1', strands: [s('Knowledge/Understanding', 100, 10), s('Thinking', 100, 10), s('Communication', 80, 10), s('Application', 87.5, 10)] },
  ] };
  // (100 + 100 + 80 + 87.5) / 4
  assert.equal(estimatedMark(c), 91.9);
});

test("a category report respects relative weights and ignores an unposted final", () => {
  const category = (name, percent, weight) => ({ name, category: name, percent, weight });
  const evaluations = [
    category("Knowledge", 100, 10), category("Thinking", 60, 30),
    category("Final/Culminating", 0, 30),
  ];
  assert.equal(displayMark({ evaluations }), 70);
  assert.equal(displayMark({ evaluations, midterm: 88 }), 88);
  assert.equal(displayMark({ evaluations: evaluations.slice(-1) }), null);
  assert.equal(estimatedMark({ evaluations: [
    { name: "Quiz", category: "Thinking", percent: 0, weight: 1 },
    { name: "Test", category: "Thinking", percent: 90, weight: 2 },
  ] }), 60, "actual assignment zeros still count");
});

test("a posted final uses course shares and a saved unposted final stays out", () => {
  const term = { name: "Knowledge", category: "Knowledge", weight: 100, percent: 90 };
  const final = { name: "Final/Culminating", category: "Final", weight: 30, percent: 0 };
  assert.equal(displayMark({ evaluations: [term, final] }), 90);
  const evaluations = [
    { ...term, name: "Knowledge and understanding", summary: true, courseWeight: 70 },
    { ...final, summary: true, courseWeight: 30, percent: 60 },
  ];
  assert.equal(displayMark({ evaluations }), 81);
  assert.equal(displayMark({ evaluations, currentMark: 85 }), 85);
});
