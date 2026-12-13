// One issue per repository. Keep this order stable across builds and replays.
// The repository, issue and base are public. Host prompts never include gold edits.
export const repositoryStudy = {
  "django__django-16256": "76e37513e22f4d9a01c7f15eee36fe44388e6670",
  "psf__requests-1142": "22623bd8c265b78b161542663ee980738441c307",
  "pylint-dev__pylint-6528": "273a8b25620467c1e5686aa8d2a1dbb8c02c78d0",
  "pytest-dev__pytest-5262": "58e6a09db49f34886ff13f3b7520dd0bcd7063cd",
  "sphinx-doc__sphinx-10673": "f35d2a6cc726f97d0e859ca7a0e1729f7da8a6c8",
  "sympy__sympy-13615": "50d8a102f0735da8e165a0369bbb994c7d0592a6"
};

export const holdout = {
  "astropy__astropy-14096": "1a4462d72eb03f30dc83a879b1dd57aac8b2c18b",
  "matplotlib__matplotlib-26342": "2aee6ccd7c7e1f8d282c1e7579f4ee546b838542",
  "mwaskom__seaborn-3187": "22cdfb0c93f8ec78492d87edb810f10cb7f57a31",
  "pallets__flask-5014": "7ee9ceb71e868944a46e1ff00b506772a53a4f1d",
  "pydata__xarray-4356": "e05fddea852d08fc0845f954b79deb9e9f9ff883",
  "scikit-learn__scikit-learn-14894": "fdbaa58acbead5a254f2e6d597dc1ab3b947f4c6"
};

export const arms = ["control", "treatment", "explicit"];

// Two panels on the same issues. Reverse conditions on the second issue
// so a time trend does not always favor the same condition.
export const cueIssues = {
  "django__django-16569": "278881e37619278789942513916acafaa88d26f3",
  "pytest-dev__pytest-5809": "8aba863a634f40560e25055d179220f0eefabe9a"
};

export function cueCondition(panel, id, arm) {
  const index = Object.keys(cueIssues).indexOf(id);
  if (index < 0 || !["a", "b"].includes(panel) || !arms.includes(arm)) throw new Error("Unknown cue assignment.");
  const candidate = (panel === "b") === (index === 0);
  return {
    candidate,
    legacyRule: arm === "explicit" || (arm === "treatment" && !candidate),
    deadline: arm === "explicit" && candidate
  };
}

// Each arm occupies each position twice. Each ordered transition occurs twice.
export function armOrder(index, three) {
  if (!three) return index % 2 ? ["treatment", "control"] : ["control", "treatment"];
  return ["012", "210", "120", "021", "201", "102"][index % 6].split("").map(k => arms[k]);
}

export function promptFor(arm, prompt) {
  return arm === "explicit"
    ? "Please use the installed submux to delegate work on this issue. You decide what to delegate and how to verify the result.\n\n" + prompt
    : prompt;
}
