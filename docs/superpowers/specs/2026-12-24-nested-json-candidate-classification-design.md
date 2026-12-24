# Nested JSON Candidate Classification — Design

Related: Issue #27. Status: owner-approved direction (A'), limited scope.

## Problem

Mixed text is scanned for `{` / `[` that look like JSON. Any candidate that is
not valid JSON blocks the complete surface. Ordinary shell tests, wiki links,
JavaScript/Python literals and DOT graphs therefore block whole Tool Results
and, at the HTTP boundary, every request whose history contains one.

## Approaches

| Approach | Trade-off |
| --- | --- |
| Treat a failed parse as text unless a sensitive key is found | Small, but a failed parse and a key search are not proof of safety; rejected |
| Exempt syntax by shape only | Skips the structured checks for the exempted span; rejected |
| Positively parse a small non-JSON grammar, then run the existing structured inspection on the extracted values (chosen) | More code; unsupported syntax still blocks |

## Contract

A heuristic inline candidate stays text only when **all** conditions hold:

1. It is not from a database source, a declared format, a JSON/JSONL/CSV fence
   or a string that is JSON-like as a whole. Those paths are unchanged.
2. One supported grammar consumes the candidate completely and contains a
   token JSON cannot contain. JSON parse failure is never an input.
3. The candidate ends before the next recognized fence boundary.
4. No extracted name is sensitive under built-in, field, column or path rules,
   including wildcards. Unverifiable names or duplicate keys do not classify.
5. The extracted value passes the same recursive structured inspection used
   for JSON with zero findings, under the shared work/depth/deadline budgets.
6. The original span remains in the text for the final whole-text scan.

7. The rest of the string, outside strictly inspected fragments, has no
   sensitive name directly before `:` or `=`. This raw check ignores brackets,
   quotes and comments, so surrounding syntax cannot hide a field. Rules made
   only of wildcards disable classification because nesting is unknown there.
   Quoted names are read whole, including spaces, punctuation, escapes and
   adjacent literals, and configured names with such characters are matched
   as written. A name that is too long or ambiguous to read counts as
   sensitive.
8. No string value or member name inside a strict fragment of the same string
   has such a name before `:` or `=`. Strict parsing proves the string, not the
   fields its text describes. A value already redacted there does not count.

Identifier escapes in a key are part of its name. A key is decoded on its own,
never the surrounding text, and the decoded name goes through the same rules
and duplicate check. Escapes that are malformed or do not form an identifier
do not classify, so the candidate blocks.

Otherwise the strict JSON path runs exactly as before. Exceptions from the
structured inspection propagate; nothing is caught and downgraded.

## Supported grammars

- JavaScript/Python literals: objects and arrays of strings, numbers and dotted
  identifiers, with an unquoted key, a single-quoted string or a Python
  constant. No spreads, calls, templates or adjacent strings.
- TypeScript type bodies: members with keyword, capitalized, generic, array,
  union, literal or nested types. OpenCode 2.5.1 sends such a signature in its
  own system prompt, so this form blocked agent requests without user input.
- Literals and type bodies skip only comments without brackets, quotes, `:` or
  `=`. Any other comment prevents a match.
- Shell `[ ... ]` / `[[ ... ]]` tests in command position with a test operator.
- Wiki links: `[[label]]` and `[[target|label]]`.
- DOT graph bodies following a `graph`, `digraph` or `subgraph` header.

In a numbered file listing, exactly consecutive `N: ` line prefixes count as
space inside a grammar. The original text is still what the final scan sees.

## Diagnostics

HTTP BLOCK responses add fixed parser codes, the candidate classification
(`strict` or `heuristic`), its evidence and the boundary. The offset is relative
to the containing string and is distinct from observed bytes. Reason codes,
audit storage and Tool notices keep their existing form.

## Accepted residual risk: separate strings

Conditions 7 and 8 apply to one string and the JSON fragments inside it.
Separate strings of a structured value, such as two messages of an HTTP
request or two members of a JSON document, are checked independently.

- **Difference from before:** a non-JSON candidate used to block the complete
  surface, and so also hid an unrelated `name: value` text in another string.
  Now `{"a": "<code>", "b": "<sensitive name>: <value>"}` can pass with the
  value visible. This is weaker than v0.7.0 for that input. It equals the
  existing result for the same document without the code.
- **Reason:** linking separate strings would block every request whose history
  contains code and, anywhere else, a text such as `password:`. That restores
  the availability failure of Issue #27.
- **Scope:** owner-accepted for separate strings only. Field, column, path and
  content rules still apply to every string. The acceptance does not extend to
  conditions 1-8, other rules or fail-closed handling, and it is no claim that
  protection is unchanged for every input.
- **Revisit when:** a real exposure through this path is observed, `name: value`
  text in strings gets its own redaction, or the host exposes message
  boundaries that allow a narrower link.

## Non-goals

Full language support, larger budgets, and exemptions by Tool, Skill, Agent or
provider. Regex literals, JSON with `...` placeholders or comments, and text
that starts with `[[` or `{` as a whole still block.
