// Emit stock Claude regex graders. No user-supplied regex syntax or flags.
export function responseGraders(checks, where) {
  if (checks === undefined) return [];
  if (!Array.isArray(checks)) throw Error(where + ' must be an array');
  return checks.map((item, i) => {
    const keys = Object.keys(item ?? {});
    const match = keys[0];
    const literal = item?.[match];
    if (keys.length !== 1 || !['contains', 'not_contains'].includes(match) || typeof literal !== 'string' || !literal.trim()) {
      throw Error(where + '[' + i + '] requires exactly one contains or not_contains literal');
    }
    return { name: 'response-' + (i + 1), type: 'regex', target: 'last_message', match, pattern: RegExp.escape(literal) };
  });
}

export function gradeResponse(grader, answer) {
  if (typeof answer !== 'string') throw Error('Missing final response for literal check');
  const found = new RegExp(grader.pattern).test(answer);
  return { name: grader.name, passed: found === (grader.match === 'contains'), evidence: grader.match + ' /' + grader.pattern + '/' };
}
