import { compareText, type Judge, type Judgment, type ReferenceChoice, type SkillChoice } from "./contract";

/**
 * Words too common to tell one entry from another. The list is fixed so the
 * same inputs always give the same choice.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  "about", "after", "all", "and", "any", "are", "before", "but", "can", "could", "did", "does", "for", "from", "get",
  "give", "has", "have", "how", "into", "its", "just", "let", "not", "one", "our", "out", "should", "some", "than",
  "that", "the", "their", "them", "then", "there", "these", "they", "this", "use", "was", "what", "when", "where",
  "which", "while", "who", "why", "will", "with", "would", "you", "your",
]);

/**
 * Lowercase words of three letters or more, without stopwords. A final `s` is
 * dropped from a word longer than three letters, so `names` and `name` match.
 * There is no other stemming, and no synonyms.
 */
export function lexicalTokens(text: string): ReadonlySet<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/gu) ?? [];
  return new Set(
    words
      .filter((word) => word.length >= 3 && !STOPWORDS.has(word))
      .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word))
  );
}

interface Option {
  readonly id: string;
  readonly text: string;
}

/**
 * Score each option by the request words it shares, weighing a word by how few
 * options have it: `ln(1 + options / optionsWithTheWord)`. Returns the options
 * with the top score in id order, or none when nothing shares a word.
 */
export function lexicalTop(prompt: string, options: readonly Option[]): readonly string[] {
  const wanted = lexicalTokens(prompt);
  const tokens = options.map((option) => ({ id: option.id, words: lexicalTokens(option.text) }));
  const weight = (word: string) => Math.log(1 + tokens.length / tokens.filter(({ words }) => words.has(word)).length);
  const scores = tokens.map(({ id, words }) => ({
    id,
    score: [...wanted].filter((word) => words.has(word)).reduce((total, word) => total + weight(word), 0),
  }));
  const top = Math.max(0, ...scores.map(({ score }) => score));
  if (top === 0) return [];
  return scores.filter(({ score }) => top - score < 1e-9).map(({ id }) => id).sort(compareText);
}

function judged<Choice>(top: readonly string[], choose: (id: string) => Choice, none: Choice): Judgment<Choice> {
  const [first] = top;
  if (first === undefined) return { choice: none };
  return top.length > 1 ? { choice: choose(first), ties: top } : { choice: choose(first) };
}

/**
 * A judge that only matches words. It is a floor to compare a reader against:
 * a wrong answer here means the wording differs, not that an agent would miss.
 * A tie goes to the first id in order and is reported as a tie.
 */
export const lexicalJudge: Judge = {
  id: "lexical",
  kind: "lexical",
  reference(request, _skill, offered) {
    const top = lexicalTop(request.prompt, offered.map(({ cue, path }) => ({ id: path, text: `${path} ${cue}` })));
    return judged<ReferenceChoice>(top, (path) => ({ kind: "reference", path }), { kind: "none" });
  },
  skill(request, offered) {
    const top = lexicalTop(request.prompt, offered.map(({ description, id }) => ({ id, text: `${id} ${description}` })));
    return judged<SkillChoice>(top, (skill) => ({ kind: "skill", skill }), { kind: "none" });
  },
};
