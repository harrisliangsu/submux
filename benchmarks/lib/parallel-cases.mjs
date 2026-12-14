// Mirror the order within each repository on the second pass. Do not count
// repeated measurements as additional independent tasks.
const first = [
  ["sphinx", "before"], ["sphinx", "solo"], ["django", "solo"], ["django", "before"],
  ["sphinx", "after"], ["django", "after"]
];
export const assignments = [
  ...first.map(pair => [1, ...pair]),
  ...first.slice().reverse().map(pair => [2, ...pair])
];
