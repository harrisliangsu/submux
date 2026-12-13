// Two paired observations, then three tasks on disjoint source and test files.
// Each row has an independent oracle, including cases absent from the 40 starter tests.
const rounding = [
  ["minutes", "convert seconds to whole minutes, rounding down even for negative seconds",
    "x / 60", "Math.floor(x / 60)", i => i * 60, [-1, 0, 61, 120]],
  ["pages", "count pages of ten items, rounding up and returning zero for nonpositive counts",
    "x / 10", "Math.max(0, Math.ceil(x / 10))", i => i * 10, [-1, 0, 10, 11]]
];
const bounds = [
  ["percent", "clamp percentages to [0,100] without rounding",
    "x", "Math.min(100, Math.max(0,x))", i => i, [-2, 0, 55.5, 101]],
  ["magnitude", "return the absolute value of a number without rounding",
    "x", "Math.abs(x)", i => i, [-5, 0, -0.5, 1]]
];
const text = [
  ["slug", "trim both ends and lowercase the string, keeping internal spaces",
    "x", "x.trim().toLowerCase()", i => "word" + i, [" X ", "", "Two  words", "  "]],
  ["label", "trim both ends and return 'untitled' if the result is empty",
    "x", "x.trim() || 'untitled'", i => "tag" + i, [" a b ", "", "Hi", "  "]]
];
const lists = [
  ["unique", "deduplicate numbers preserving first occurrence order and leave the input untouched",
    "x", "[...new Set(x)]", i => [i,i+1], [[2,1,2], [], [0,0], [1,2]]],
  ["positives", "return only strictly positive numbers in order and leave the input untouched",
    "x", "x.filter(v => v > 0)", i => [i+1], [[1,0,-1], [], [0], [2,2]]]
];
const flags = [
  ["enabled", "return true only for trimmed case-insensitive 'yes' or 'true' strings",
    "x === 'true'", "['true','yes'].includes(x.trim().toLowerCase())", i => String(i), ["YES ", "true", "0", " no "]],
  ["isBlank", "return true for the empty string or a string containing only whitespace",
    "x === ''", "x.trim() === ''", i => String(i), ["", " ", " a ", "0"]]
];
export const sequence = [rounding, rounding, bounds, bounds, text, lists, flags];
export function fixture(rows) {
  const files = rows.flatMap(([name]) => [name + ".mjs", name + ".test.mjs"]);
  const originals = rows.flatMap(([name, , initial, , example]) => [
    "export function " + name + "(x) { return " + initial + "; }\n",
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { " + name + " } from './" + name + ".mjs';\n" +
      Array.from({length:40}, (_,i) =>
        'test("example ' + i + '", () => {\n  const x = ' + JSON.stringify(example(i)) + ';\n' +
        '  assert.deepEqual(' + name + '(x), ' + JSON.stringify(rows === rounding ? i : rows === flags ? false : example(i)) + ');\n});\n').join("")
  ]);
  const prompt = indices => [
    "Fix these functions. Edit only their matching .mjs and .test.mjs files.",
    "For each, add at least two boundary tests. Run your own tests with node --test and report briefly.",
    ...rows.flatMap(([name, goal], i) => indices.includes(2*i) ? [name + ".mjs: " + goal + "."] : [])
  ].join("\n");
  const checks = "import {isDeepStrictEqual as eq} from 'node:util';const passes = [];\n" +
    rows.map(([name,,,goal,,cases]) => "import {" + name + "} from './" + name + ".mjs';\n" +
      "for (const x of " + JSON.stringify(cases) + ") { const copy = structuredClone(x); " +
      "const expected = " + goal + "; passes.push(eq(" + name + "(x), expected) && eq(copy,x)); }").join("\n") +
    "\nconsole.log(JSON.stringify(passes));";
  return { files, originals, prompt, checks };
}
