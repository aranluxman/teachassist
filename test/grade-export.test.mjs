import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const memoryStorage = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k), clear: () => data.clear() };
};
beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
});

const { gradesCsv, csvCell, exportFileName } = await import('../frontend/js/grade-export.js');

const courses = [
  {
    code: 'MTH1W1-01', name: 'Mathematics, Grade 9', teacher: 'Ms. Patel', currentMark: 92.456, midterm: 88,
    evaluations: [{
      name: 'Unit 1 Test', weight: 10, date: '2026-10-02', feedback: 'Great work, "show steps"',
      strands: [
        { category: 'Knowledge/Understanding', percent: 95, mark: 19, outOf: 20, weight: 4 },
        { category: 'Thinking', percent: 80, mark: 8, outOf: 10, weight: 3 },
      ],
    }],
  },
  { code: 'FIF1D1-02', name: 'Core French, Grade 9', teacher: '=HYPERLINK("x")', currentMark: 0, midterm: 74 },
];

test('simple export: one row per course with the shown mark', () => {
  const lines = gradesCsv(courses, 'simple').trim().split('\r\n');
  assert.equal(lines[0], 'Course code,Course,Teacher,Displayed mark (%),Midterm (%),Mark source');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^MTH1W1,/);
  assert.match(lines[1], /,Ms\. Patel,92\.5,88,Current mark$/);
  // A 0% is a placeholder, so the midterm is shown instead.
  assert.match(lines[2], /,74,74,Midterm mark$/);
});

test('detailed export: one row per strand, with score and weight', () => {
  const lines = gradesCsv(courses, 'detailed').trim().split('\r\n');
  assert.equal(lines[0], 'Course code,Course,Assessment,Strand,Mark (%),Score,Out of,Weight,Date,Feedback');
  assert.equal(lines.length, 3, 'two strands, no rows for a course without assessments');
  assert.match(lines[1], /,Unit 1 Test,Knowledge\/Understanding,95,19,20,4,2026-10-02,"Great work, ""show steps"""$/);
  assert.match(lines[2], /,Thinking,80,8,10,3,/);
});

test('spreadsheet formulas in text are defused', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('  =SUM(A1)'), "'  =SUM(A1)");
  assert.equal(csvCell('\n+1'), "\"'\n+1\"");
  assert.equal(csvCell('  A-'), '  A-');
  assert.equal(csvCell(-5), '-5', 'real numbers are left alone');
  assert.match(gradesCsv(courses, 'simple'), /"'=HYPERLINK\(""x""\)"/);
});

test('file names say which export and when', () => {
  const day = new Date(2026, 11, 3);
  assert.equal(exportFileName('simple', day), 'teachassist-grades-simple-2026-12-03.csv');
  assert.equal(exportFileName('detailed', day), 'teachassist-grades-detailed-2026-12-03.csv');
});

test('the spreadsheet identifies saved and estimated marks', () => {
  const lines = gradesCsv([{ ...courses[0], saved: true }, { ...courses[0], currentMark: null }]).trim().split('\r\n');
  assert.match(lines[1], /,Last saved mark$/);
  assert.match(lines[2], /,Estimated mark$/);
});

test('a summary CSV uses course weight and leaves unposted category marks blank', () => {
  const evaluations = [
    { name: "Knowledge", category: "Knowledge", summary: true, weight: 100, courseWeight: 70, percent: 90 },
    { name: "Final/Culminating", category: "Final", summary: true, percent: 0, weight: 30 },
  ];
  const csv = gradesCsv([{ ...courses[0], evaluations }], "detailed");
  assert.match(csv, /,Category summary,Knowledge,90,,,70,,/);
  assert.match(csv, /,Category summary,Final\/Culminating,,,,30,,/);
});
