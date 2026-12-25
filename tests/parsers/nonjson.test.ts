import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/schema"
import { PolicyEngine } from "../../src/policies/engine"
import type { AegisConfig } from "../../src/config/schema"

const F = "\x60\x60\x60"
const OPAQUE = "opaque-value-7731"
const CANARY = "AEGIS_FAKE_KEY_123456789"

function run(text: string, config: Partial<AegisConfig> = {}, sourceId?: string) {
  return new PolicyEngine({ ...defaultConfig(), ...config }).evaluateValue(text, { boundary: "tool", sourceId })
}
const fence = (language: string, body: string) => `${F}${language}\n${body}\n${F}`

const ORDINARY: Record<string, string> = {
  "object argument": "Call dispatch({ name: 'x', retry: 2 }) next.",
  "double-quoted object argument": 'Call dispatch({ name: "x", nested: { ok: true } }) next.',
  "unlabelled fence object": fence("", "Task({ description: 'do it', prompt: 'read README.md' })"),
  "array of objects in a TypeScript fence": fence("typescript", "expect(r).toEqual([{ id: 1 }])"),
  "single-quoted array": fence("typescript", "const a = ['x', 'y',]"),
  "Python dictionary": "Example: {'name': 'x', 'n': -1.5, 'done': True}",
  "Python dictionary with JSON-style keys": fence("python", 'row = {"name": x, "done": None}'),
  "flow mapping": "on: { push: { branches: [main] } }",
  "object with a plain comment": "f({ a: 1, // first item\n b: 'x' /* second item */ })",
  "tool signature": `search(input: {
  query?: string,
}): {
  items: Array<{
      path: string,
      description: string,
    }>,
  /** @integer @minimum 0 */
  remaining: number,
  next: { offset: number } | null,
}`,
  "TypeScript type members": "type T = {\n  requests: number\n  readonly kind: 'a' | \"b\"\n  paths?: Record<string, string[]>;\n}",
  "shell test": fence("bash", 'if [ "$x" = y ]; then echo ok; fi'),
  "shell double test": fence("bash", '[[ "$x" == y && -n "$z" ]] && echo ok'),
  "wiki link": "See [[some-page]] and [[docs/guide#intro|the guide]].",
  "DOT graph": fence("dot", 'digraph g {\n  "Ready?" [shape=diamond];\n  "Ready?" -> "Run it" [label="yes"];\n}'),
  "DOT subgraph": fence("dot", 'digraph g {\n  rankdir=TB;\n  subgraph cluster_a {\n    "A" -> "B";\n  }\n}'),
}

describe("Issue #27: positively classified non-JSON candidates", () => {
  for (const [name, text] of Object.entries(ORDINARY)) {
    test(`${name} stays unchanged`, () => {
      const result = run(`Intro.\n${text}\n`)
      expect(result.decision).toBe("ALLOW")
      expect(result.value).toBe(`Intro.\n${text}\n`)
    })
    test(`${name} keeps the whole-text scan and later JSON inspection`, () => {
      const result = run(`Intro.\n${text}\n${CANARY}\nthen {"password":"${OPAQUE}"} end`)
      expect(result.decision).toBe("REDACT")
      expect(String(result.value)).not.toContain(OPAQUE)
      expect(String(result.value)).not.toContain(CANARY)
      expect(String(result.value)).toContain(text)
    })
  }

  test("a custom pattern may span a classified candidate and its surroundings", () => {
    const result = run("start f({ a: 'x' }) finish", {
      customPatterns: { span: { pattern: "start f\\(\\{ a: 'x' \\}\\) finish", category: "synthetic" } },
    })
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain("start")
  })
})

describe("non-JSON literal key normalization", () => {
  test("numeric keys use the JavaScript property key for field rules", () => {
    const result = run("row = { 1e2: '" + OPAQUE + "' }", {
      fieldRules: { "100": "BLOCK" },
    })

    expect(result.decision).toBe("BLOCK")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("an overlong array label rejects the complete candidate", () => {
    const label = "a".repeat(129)
    const result = run(`f([['id', '${label}'], ['1', '${OPAQUE}']])`, {
      fieldRules: { [label]: "REDACT" },
    })

    expect(result.decision).toBe("BLOCK")
    expect(String(result.value)).not.toContain(OPAQUE)
  })
})

const REFUSED: Record<string, string> = {
  "sensitive key": `f({ password: '${OPAQUE}' })`,
  "nested sensitive key": `f([{ a: { token: '${OPAQUE}' } }])`,
  "sensitive key with an expression value": "f({ password: value })",
  "escaped sensitive key": `f({ 'pass\\x77ord': '${OPAQUE}' })`,
  "unicode-escaped identifier key": `f({ a: 1, pass\\u0077ord: '${OPAQUE}' })`,
  "adjacent string key": `x = {'pass' 'word': '${OPAQUE}', 'a': 1}`,
  "computed key": `f({ a: 1, ['pass' + 'word']: '${OPAQUE}' })`,
  "spread": "f({ a: 1, ...rest })",
  "JSON string inside a literal": `f({ body: '{"password":"${OPAQUE}"}' })`,
  "escaped JSON string inside a literal": `f({ body: '{\\x22password\\x22:"${OPAQUE}"}' })`,
  "JSON hidden in a comment": `f({ a: 1, /* {"password":"${OPAQUE}"} */ b: 2 })`,
  "assignment in a comment": `f({ a: 1, /* password=${OPAQUE} */ b: 2 })`,
  "field in a line comment": `f({ a: 1, // note: ${OPAQUE}\n b: 2 })`,
  "sensitive type member": "type T = { items: Array<{ password: string }> }",
  "sensitive value in a type body": `type T = { items: Array<{ password: '${OPAQUE}' }> }`,
  "JSON string in a type body": `type T = { items: Array<{ a: '{"password":"${OPAQUE}"}' }> }`,
  "lower case value in a type body": `type T = { items: Array<x>, note: ${OPAQUE} }`,
  "loose multi-line values": `x = {\n  id: 1\n  note: ${OPAQUE}\n}`,
  "duplicate type members": `type T = { a: string; a: '${OPAQUE}' }`,
  "sensitive array header": `f([['id', 'password'], ['1', '${OPAQUE}']])`,
  "duplicate keys": `f({ a: '${OPAQUE}', a: 'x' })`,
  "duplicate keys across quoting": `f({ a: '${OPAQUE}', "a": 'x' })`,
  "unclosed literal": `f({ a: '${OPAQUE}'`,
  "mismatched literal": `f({ a: ['${OPAQUE}'} )`,
  "broken JSON value": `out {"a": ${OPAQUE}}`,
  "broken JSON array": `out ["a", ${OPAQUE}]`,
  "bare identifier in JSON-style object": "out {"+'"a": value}',
  "trailing comma JSON": 'out {"a": 1,}',
  "JSON placeholder": 'out {"a": ...}',
  "shell test on a sensitive name": `if [ "$DB.password" == "${OPAQUE}" ]; then`,
  "shell test on a plain sensitive name": `if [ "$password" == "${OPAQUE}" ]; then`,
  "shell-like array outside command position": `value [ "a" == "${OPAQUE}" ]`,
  "shell-like array without an operator": `[INFO] x\n[ "a" "${OPAQUE}" ]`,
  "sensitive wiki label": "See [[password|" + OPAQUE + "]]",
  "nested bare array": `out [[a, ${OPAQUE}]]`,
  "DOT sensitive attribute": `digraph g { "A" [password="${OPAQUE}"]; }`,
  "DOT sensitive node": `digraph g { "password" -> "${OPAQUE}"; }`,
  "JSON after a DOT header": `digraph g { "note": ${OPAQUE} }`,
  "explicit JSON fence": fence("json", "{ a: 'x' }"),
  "explicit JSONL fence": fence("jsonl", "{ a: 'x' }"),
}

describe("Issue #27: unproven candidates keep failing closed", () => {
  for (const [name, text] of Object.entries(REFUSED)) {
    test(name, () => {
      const result = run(`Intro.\n${text}\n`)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }

  test("strings that are JSON-like as a whole stay strict", () => {
    for (const text of ["{ a: 'x' }", "[{ a: 'x' }]", "[[page]]"]) {
      expect(run(text).reason).toBe("NESTED_JSON_PARSE_FAILED")
    }
  })

  test("declared JSON does not use the literal grammar", () => {
    const engine = new PolicyEngine(defaultConfig())
    expect(engine.evaluate("x({ a: 'y' })", { format: "json" }).reason).toBe("HTTP_JSON_PARSE_FAILED")
    expect(engine.evaluate("{ a: 'y' }", { format: "jsonl" }).reason).toBe("HTTP_JSONL_PARSE_FAILED")
  })

  test("a classified literal cannot cross a fence boundary", () => {
    const text = `f({ a: 'x',\n${fence("json", `{"password":"${OPAQUE}"}`)}\n b: 'y' })`
    const result = run(text)
    expect(result.decision).toBe("BLOCK")
  })

  test("database sources never classify candidates", () => {
    const config = { sensitiveSources: { db: { type: "database" as const, allowlist: ["a"] } } }
    expect(run("rows f({ a: 'x' })", config, "db").decision).toBe("BLOCK")
  })
})

describe("Issue #27: groups enclosing a classified candidate", () => {
  const inner = ["['x']", "[{ id: 1 }]", "f({ a: 'x' })"]
  const outer: Record<string, (value: string) => string> = {
    "shorthand first": (value) => `x({ a, b: ${value}, password: '${OPAQUE}' })`,
    "sensitive field before the candidate": (value) => `x({ a, password: '${OPAQUE}', b: ${value} })`,
    "spread first": (value) => `x({ ...rest, b: ${value}, password: '${OPAQUE}' })`,
    "comment first": (value) => `x({ /* n */ b: ${value}, password: '${OPAQUE}' })`,
    "deeper nesting": (value) => `x({ a, b: { ...r, c: ${value} }, password: '${OPAQUE}' })`,
    "brace inside a string": (value) => `x({ a, s: '}', b: ${value}, password: '${OPAQUE}' })`,
    "unclosed group": (value) => `x({ a, b: ${value}, password: '${OPAQUE}'`,
    "escaped key": (value) => `x({ a, b: ${value}, pass\\u0077ord: '${OPAQUE}' })`,
    "function body": (value) => `function f() {\n  g(${value})\n  return { a, password: '${OPAQUE}' }\n}`,
  }
  for (const [name, build] of Object.entries(outer)) {
    test(`${name} with a sensitive field stays blocked`, () => {
      for (const value of inner) expect(run(`Intro ${build(value)}`).decision).toBe("BLOCK")
    })
  }
  test("computed key first", () => {
    expect(run(`x({ ['a']: 1, password: '${OPAQUE}' })`).decision).toBe("BLOCK")
  })
  test("custom rules and DOT attributes", () => {
    const rules = { fieldRules: { code: "BLOCK" as const } }
    expect(run(`x({ a, b: ['x'], code: '${OPAQUE}' })`, rules).decision).toBe("BLOCK")
    expect(run(`digraph g { rankdir=TB; subgraph c { "A" -> "B"; } "C" [code="${OPAQUE}"]; }`, rules).decision).toBe("BLOCK")
  })
  test("benign groups and separate statements stay allowed", () => {
    for (const text of [
      "x({ a, b: ['x'], name: 'y' })",
      "function f() {\n  const p = 'a/b' // don't stop\n  return g({ a: 'x' }) / 2\n}",
      "f() { if [ \"$x\" = y ]; then echo /tmp; fi; }",
    ]) expect(run(`Intro ${text}`).decision).toBe("ALLOW")
  })
})

describe("Issue #27: fields outside a classified candidate", () => {
  const code: Partial<AegisConfig> = { fieldRules: { code: "BLOCK" } }
  const cases: [string, string, Partial<AegisConfig>?][] = [
    ["parent key", `service:\n  password: ['${OPAQUE}']`],
    ["parent of an object", `x\ncredentials: { user: 'u', key: '${OPAQUE}' }`],
    ["assignment", `const password = { value: '${OPAQUE}' }`],
    ["keyword argument", `login(password={'v': '${OPAQUE}'})`],
    ["wiki-shaped value", `password: [[${OPAQUE}]]`],
    ["member assignment", `this.code = ['${OPAQUE}']`, code],
    ["bracket in a regular expression", `x({ a, r: /}/, b: ['x'], password: '${OPAQUE}' })`],
    ["bracket in a comment", `x({ a, /* } */ b: ['x'], password: '${OPAQUE}' })`],
    ["quote in a regular expression", `function f(s) {\n  s.replace(/"/g, '')\n  log({ a: 'x' })\n  return { r, password: '${OPAQUE}' }\n}`],
    ["private member marker", `class C { #a = 1; o = { id: 1 }; password: string = '${OPAQUE}' }`],
    ["optional member", `class C { o = { id: 1 }; password?: string = '${OPAQUE}' }`],
    ["definite member", `class C { o = { id: 1 }; password!: string = '${OPAQUE}' }`],
    ["comment after the name", `x({ a, b: ['x'], password /* n */ : '${OPAQUE}' })`],
    ["adjacent string key", `x({ a, b: ['x'], 'pass' 'word': '${OPAQUE}' })`],
    ["Unicode name", `x({ a, b: ['x'], パスワード: '${OPAQUE}' })`, { fieldRules: { "パスワード": "REDACT" } }],
    ["nested DOT attribute", `f(\x60digraph g { rankdir=TB; subgraph c { "A" -> "B"; } "C" [code="${OPAQUE}"]; }\x60)`, code],
    ["wildcard-only path", `x({ a, kind: { yy: '${OPAQUE}' } })`, { pathRules: { "*.*.*": "REDACT" } }],
  ]
  for (const [name, text, config] of cases) {
    test(name, () => {
      const result = run(text, config)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }

  test("an undecodable key is not dropped in favour of a later token", () => {
    expect(run(`x({ a: 1, password\\u200b 5: '${OPAQUE}' })`).decision).toBe("BLOCK")
  })
  test("JSON constants are not evidence of another notation", () => {
    expect(run('out {"a": null, "note": Opaquevalue7731}').decision).toBe("BLOCK")
    expect(run('x({ a, password: p, b: {"k": null} })').decision).toBe("ALLOW")
  })
})

describe("Issue #27: configured names that are not identifiers", () => {
  const around: Record<string, (key: string) => string> = {
    "after the candidate": (key) => `x({ a, b: ['x'], ${key}: '${OPAQUE}' })`,
    "before the candidate": (key) => `x({ a, ${key}: '${OPAQUE}', b: ['x'] })`,
    "parent of the candidate": (key) => `x\n${key}: ['${OPAQUE}']`,
    "after confusing syntax": (key) => `x({ a, r: /["'}]/, b: ['x'], ${key}: '${OPAQUE}' })`,
  }
  const names = ["customer code", "customer/code", "customer@code", "customer:code", "customer=code",
    "code (internal)", "code?", "[code]", "customer-code", "顧客 コード"]
  for (const [place, build] of Object.entries(around)) {
    for (const name of names) {
      test(`${name}, ${place}`, () => {
        const keys = [`'${name}'`, `"${name}"`, `['${name}']`, `'''${name}'''`, `'${name}' /* n */`]
        // Before the candidate, this spelling hides the candidate itself, so
        // classification (and this check) never starts. v0.7.0 does the same.
        if (place !== "before the candidate") keys.push(`'${name}' // n\n`)
        const configs: Partial<AegisConfig>[] = [
          { fieldRules: { [name]: "BLOCK" } }, { fieldRules: { [name]: "REDACT" } },
          { columnRules: { [name]: "REDACT" } },
          { pathRules: { [`*.${name}`]: "REDACT" } }, { pathRules: { [`${name}.*`]: "BLOCK" } },
        ]
        for (const key of keys) {
          for (const config of configs) {
            const result = run(build(key), config)
            expect(result.decision).toBe("BLOCK")
            expect(JSON.stringify(result)).not.toContain(OPAQUE)
          }
        }
      })
    }
  }

  const rule: Partial<AegisConfig> = { fieldRules: { "customer code": "BLOCK", "customer's code": "BLOCK" } }
  test("escaped, adjacent, unquoted and commented spellings", () => {
    const gap = " ".repeat(2_000)
    const keys = ["'customer\\x20code'", "'customer\\u0020code'", "'customer ' 'code'", "'customer ' + 'code'",
      "'customer\\'s code'", "customer code", "'Customer Code'", "'note' 'customer ' 'code'",
      "'customer code' // a\n // b\n", "'customer code' // a # b // c\n", `'customer code'${gap}`,
      `'customer code' /*${gap}*/`, `'customer code' //${gap}\n`]
    for (const key of keys) {
      for (const place of ["after the candidate", "parent of the candidate"]) {
        expect(run(around[place]!(key), rule).decision).toBe("BLOCK")
      }
    }
  })

  test("source-specific names", () => {
    for (const source of [{ sensitiveFields: ["customer code"] }, { sensitivePaths: ["a.customer code"] },
      { sensitiveColumns: ["customer code"] }]) {
      const config: Partial<AegisConfig> = { sensitiveSources: { svc: { type: "json", ...source } } }
      expect(run(around["after the candidate"]!("'customer code'"), config, "svc").decision).toBe("BLOCK")
    }
  })

  test("similar names, ALLOW rules and inline code do not block", () => {
    for (const key of ["'customer name'", "'customer codes'", "'subcustomer code'"]) {
      expect(run(around["after the candidate"]!(key), rule).decision).toBe("ALLOW")
    }
    const allow: Partial<AegisConfig> = { fieldRules: { "customer code": "ALLOW" } }
    expect(run(around["after the candidate"]!("'customer code'"), allow).decision).toBe("ALLOW")
    expect(run("f({ a: 'x' })\nCall `session.get(id).messageID`: then stop.").decision).toBe("ALLOW")
    expect(run("f({ a: 'x' })\nTitle #1\n========\n################\n====").decision).toBe("ALLOW")
  })

  test("a line comment cannot separate a built-in name from its value", () => {
    for (const mark of ["//", "#"]) {
      expect(run(around["after the candidate"]!(`password ${mark} n\n`)).decision).toBe("BLOCK")
    }
  })

  test("dense separators stay bounded", () => {
    for (const unit of ["':", ":", "'a''b':", "*/:", "#\n:"]) {
      const started = performance.now()
      run(`f({ a: 'x' }) ${unit.repeat(Math.floor(500_000 / unit.length))}`, rule)
      expect(performance.now() - started).toBeLessThan(4_000)
    }
  })
})

describe("Issue #27: names that reach the reading limit", () => {
  const places: Record<string, (key: string) => string> = {
    "after the candidate": (key) => `x({ a, b: ['x'], ${key}: '${OPAQUE}' })`,
    "parent of a candidate": (key) => `f({ a: 'x' })\n${key}: ['${OPAQUE}']`,
  }
  const x = (count: number) => "x".repeat(count)
  const escaped = (name: string, zeros: number) =>
    [...name].map((ch) => `\\u{${"0".repeat(zeros)}${ch.charCodeAt(0).toString(16)}}`).join("")
  const block = (name: string): Partial<AegisConfig> => ({ fieldRules: { [name]: "BLOCK" } })
  const long = x(1_100)
  const triple = "'".repeat(3)
  const unread: [string, string, Partial<AegisConfig>][] = [
    ["unquoted name", long, block(long)],
    ["single-quoted name", `'${long}'`, block(long)],
    ["double-quoted name", `"${long}"`, block(long)],
    ["triple-quoted name", `${triple}${long}${triple}`, block(long)],
    ["computed name", `['${long}']`, block(long)],
    ["dotted name", `password.${long}`, {}],
    ["escaped quote at the limit", `'a\\'${x(1_022)}'`, block(`a'${x(1_022)}`)],
    ["escaped spelling", escaped("customercodevalues", 60), block("customercodevalues")],
    ["escape crossing the limit", `password\\u{${"0".repeat(40)}61}${x(1_000)}`, block(`passworda${x(1_000)}`)],
    ["escape with many digits", `pass\\u{${"0".repeat(70)}77}ord`, {}],
    ["adjacent literals, wide gap", `'pass'${" ".repeat(1_100)}'word'`, {}],
    ["joined literals, wide gap", `'pass' +${" ".repeat(1_100)}'word'`, {}],
    ["adjacent literals, long part", `'customer ' '${long}'`, block(`customer ${long}`)],
  ]
  for (const [name, key, config] of unread) {
    test(`blocks: ${name}`, () => {
      for (const build of Object.values(places)) {
        const result = run(build(key), config)
        expect(result.decision).toBe("BLOCK")
        expect(JSON.stringify(result)).not.toContain(OPAQUE)
      }
    })
  }

  test("every length around the limit protects a configured name", () => {
    for (let length = 1_015; length <= 1_030; length++) {
      const name = `a${x(length - 1)}`
      for (const key of [name, `'${name}'`, `'a' '${x(length - 1)}'`, `'a'${" ".repeat(length)}'b'`]) {
        const config = block(key.endsWith("'b'") ? "ab" : name)
        for (const build of Object.values(places)) expect(run(build(key), config).decision).toBe("BLOCK")
      }
    }
  })

  test("a name whose start is within the limit is still read normally", () => {
    for (const key of [x(1_000), x(1_024), `'${x(1_000)}'`, `'${x(1_021)}'`, `'a' '${x(1_000)}'`]) {
      for (const build of Object.values(places)) expect(run(build(key), block("customer code")).decision).toBe("ALLOW")
    }
    // The start of the input is a certain start, however little precedes it.
    expect(run(`${x(1_024)}: f({ a: 'x' })`).decision).toBe("ALLOW")
    // Long runs that are not directly before a separator are not names.
    expect(run(`f({ a: 'x' }) ${x(5_000)} name: y, 'it' ${" ".repeat(3_000)} end`).decision).toBe("ALLOW")
  })
})

describe("Issue #27: a strict JSON fragment before a separator", () => {
  const code: Partial<AegisConfig> = { fieldRules: { "customer code": "BLOCK" } }
  const places: Record<string, (key: string) => string> = {
    "after the candidate": (key) => `x({ a, b: ['x'], ${key}: '${OPAQUE}' })`,
    "before the candidate": (key) => `x({ a, ${key}: '${OPAQUE}', b: ['x'] })`,
    "in another object": (key) => `f({ a: 'x' }) y({ a, ${key}: '${OPAQUE}' })`,
    "parent of a candidate": (key) => `x\n${key}: ['${OPAQUE}']`,
    "parent of strict JSON": (key) => `f({ a: 'x' })\n${key}: ["${OPAQUE}"]`,
    "assignment": (key) => `f({ a: 'x' })\nobj ${key} = '${OPAQUE}'`,
  }
  const keys: [string, Partial<AegisConfig>][] = [
    ['["password"]', {}], ['[ "password" ]', {}], ['["\\u0070assword"]', {}], ['[["password"]]', {}],
    ['["password"] /* n */', {}], ['["password"]?', {}], ['["password"]!', {}],
    ['["customer code"]', code], ['["customer code"]', { columnRules: { "customer code": "REDACT" } }],
    ['["customer code"]', { pathRules: { "*.customer code": "REDACT" } }],
    [`["password.${"x".repeat(1_100)}"]`, {}],
    ['password /* ["x"] */', {}], ["'password' /* {\"a\":1} */", {}],
  ]
  for (const [place, build] of Object.entries(places)) {
    test(`a sensitive name blocks, ${place}`, () => {
      for (const [key, config] of keys) {
        const result = run(build(key), config)
        expect(result.decision).toBe("BLOCK")
        expect(JSON.stringify(result)).not.toContain(OPAQUE)
      }
    })
  }

  test("other names, elements and values stay allowed", () => {
    for (const build of Object.values(places)) {
      for (const key of ['["note"]', '["customer name"]', '["note"] /* n */']) expect(run(build(key), code).decision).toBe("ALLOW")
    }
    for (const text of ['["password", "note"] and name: y', '["password"], name: y', '["password"]. Next: y', '{"a":1}: y']) {
      expect(run(`f({ a: 'x' }) ${text}`).decision).toBe("ALLOW")
    }
  })

  test("a redacted fragment next to a candidate is still redacted, not blocked", () => {
    const result = run(`f({ a: 'x' }) {"password":"${OPAQUE}"} name: y`)
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result)).not.toContain(OPAQUE)
  })

  test("many fragments stay bounded", () => {
    for (const unit of ["[1] ", '["a"]: ', '["a"]']) {
      const started = performance.now()
      run(`f({ a: 'x' }) ${unit.repeat(Math.floor(200_000 / unit.length))}`, code)
      expect(performance.now() - started).toBeLessThan(4_000)
    }
  })
})

describe("Issue #27: string values of a strict JSON fragment next to a candidate", () => {
  const code: Partial<AegisConfig> = { fieldRules: { "customer code": "BLOCK" } }
  const field = `'customer code': '${OPAQUE}'`
  const fragments: Record<string, [string, Partial<AegisConfig>?]> = {
    "array element": [JSON.stringify([field])],
    "object value": [JSON.stringify({ text: field })],
    "deep value": [JSON.stringify({ a: [{ b: field }] })],
    "double quotes": [JSON.stringify({ text: `"customer code": "${OPAQUE}"` })],
    "JSON inside a string": [JSON.stringify({ text: JSON.stringify([field]) })],
    "text with its own JSON": [JSON.stringify({ text: `see [1] ${field}` })],
    "table text": [JSON.stringify({ text: `a,b\n${field},1\nc,d` })],
    "joined name": [`["+ 'custom'${" ".repeat(3_000)}+'er code' /* n */: '${OPAQUE}' , "]`],
    "column rule": [JSON.stringify([field]), { columnRules: { "customer code": "REDACT" } }],
    "path rule": [JSON.stringify([field]), { pathRules: { "*.customer code": "REDACT" } }],
    "built-in name": [JSON.stringify([`password: ${OPAQUE}`]), {}],
    "quoted value with spaces": [JSON.stringify([`password='a b ${OPAQUE}'`]), {}],
    "existing marker": [JSON.stringify([`password=[AEGIS_REDACTED] ${OPAQUE}`]), {}],
    "explicit fence": [fence("json", JSON.stringify({ text: field }))],
  }
  for (const [name, [fragment, config = code]] of Object.entries(fragments)) {
    test(`blocks: ${name}`, () => {
      for (const text of [`f({ a: 'x' })\n${fragment}\n`, `t\n${fragment}\nf({ a: 'x' })`]) {
        const result = run(text, config)
        expect(result.decision).toBe("BLOCK")
        expect(JSON.stringify(result)).not.toContain(OPAQUE)
      }
    })
  }

  test("redacted fields and values stay redacted, not blocked", () => {
    const cases: [unknown, "REDACT" | "BLOCK"][] = [
      [{ password: OPAQUE }, "REDACT"],
      [{ a: [{ password: `password: ${OPAQUE}` }] }, "BLOCK"],
      [[`password=${OPAQUE}`], "REDACT"],
      [{ text: `run --password=${OPAQUE} now` }, "REDACT"],
      [{ text: `password='${OPAQUE}' and more` }, "REDACT"],
      [[`password = "${OPAQUE}"`], "REDACT"],
      [{ text: JSON.stringify({ password: OPAQUE }) }, "REDACT"],
    ]
    for (const [value, decision] of cases) {
      const result = run(`f({ a: 'x' }) ${JSON.stringify(value)} end`)
      expect(result.decision).toBe(decision)
      expect(JSON.stringify(result)).not.toContain(OPAQUE)
    }
  })

  test("other strings, and fragments without a candidate, are unchanged", () => {
    for (const value of [{ text: "note: hello" }, ["'customer name': 'y'"], { text: "customer code" }, { password: "" }]) {
      expect(run(`f({ a: 'x' }) ${JSON.stringify(value)} end`, code).decision).toBe("ALLOW")
    }
    expect(run(`t ${JSON.stringify({ text: field })} end`, code).decision).toBe("ALLOW")
    expect(run(JSON.stringify({ text: field }), code).decision).toBe("ALLOW")
    // Separate strings of one document are separate texts.
    expect(run(JSON.stringify({ a: "f({ a: 'x' })", b: field }), code).decision).toBe("ALLOW")
  })
})

describe("Issue #27: member names of a strict JSON fragment next to a candidate", () => {
  const code: Partial<AegisConfig> = { fieldRules: { "customer code": "BLOCK" } }
  const custom = `customer code: ${OPAQUE}`
  const fragments: Record<string, [string, Partial<AegisConfig>?]> = {
    "configured name": [JSON.stringify({ [custom]: 1 })],
    "quoted name": [JSON.stringify({ [`'customer code': '${OPAQUE}'`]: 1 })],
    "deep member": [JSON.stringify({ a: [{ b: { [custom]: 1 } }] })],
    "JSON inside a string": [JSON.stringify({ text: JSON.stringify({ [custom]: 1 }) })],
    "column rule": [JSON.stringify({ [custom]: 1 }), { columnRules: { "customer code": "REDACT" } }],
    "path rule": [JSON.stringify({ [custom]: 1 }), { pathRules: { "*.customer code": "REDACT" } }],
    "built-in name": [JSON.stringify({ [`password: ${OPAQUE}`]: 1 }), {}],
    "built-in name, redacted value": [JSON.stringify({ [`password: ${OPAQUE}`]: "x" }), {}],
    "quoted value with spaces": [JSON.stringify({ [`password='a ${OPAQUE}'`]: 1 }), {}],
    "existing marker": [JSON.stringify({ [`password=[AEGIS_REDACTED] ${OPAQUE}`]: 1 }), {}],
    "JSON inside a name": [JSON.stringify({ [JSON.stringify([`"customer code": "${OPAQUE}"`])]: 1 })],
    "JSON inside a name, deeper": [JSON.stringify({ [JSON.stringify([JSON.stringify([`"customer code": "${OPAQUE}"`])])]: 1 })],
    "explicit fence": [fence("json", JSON.stringify({ [custom]: 1 }))],
  }
  for (const [name, [fragment, config = code]] of Object.entries(fragments)) {
    test(`blocks: ${name}`, () => {
      for (const text of [`f({ a: 'x' })\n${fragment}\n`, `t\n${fragment}\nf({ a: 'x' })`]) {
        const result = run(text, config)
        expect(result.decision).toBe("BLOCK")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  test("ordinary redaction is not turned into a block", () => {
    const cases: [unknown, "REDACT" | "BLOCK"][] = [
      [{ password: OPAQUE }, "REDACT"],
      [{ [`password=${OPAQUE}`]: 1 }, "REDACT"],
      [{ a: { [`run --password=${OPAQUE}`]: "x" } }, "REDACT"],
      [{ password: { [`password: ${OPAQUE}`]: 1 } }, "BLOCK"],
    ]
    for (const [value, decision] of cases) {
      const result = run(`f({ a: 'x' }) ${JSON.stringify(value)} end`)
      expect(result.decision).toBe(decision)
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("other names, and fragments without a candidate, are unchanged", () => {
    for (const value of [{ "note: x": 1 }, { "customer name: y": 1 }, { "build:watch": "run" }, { "customer code": 1 }]) {
      const config = "customer code" in value ? {} : code
      expect(run(`f({ a: 'x' }) ${JSON.stringify(value)} end`, config).decision).toBe("ALLOW")
    }
    expect(run(`t ${JSON.stringify({ [custom]: 1 })} end`, code).decision).toBe("ALLOW")
    expect(run(JSON.stringify({ [custom]: 1 }), code).decision).toBe("ALLOW")
  })
})

describe("Issue #27: partly replaced values in a strict JSON fragment", () => {
  const pattern = (source: string, name = "customer code"): Partial<AegisConfig> =>
    ({ customPatterns: { part: { pattern: source, category: "synthetic" } }, fieldRules: { [name]: "BLOCK" } })
  const partial: [string, string, Partial<AegisConfig>?][] = [
    ["prefix of a value", `password:abc${OPAQUE}`, pattern("abc")],
    ["prefix, configured name", `customer code=abc${OPAQUE}`, pattern("abc")],
    ["first word", `password:abc ${OPAQUE}`, pattern("abc")],
    ["first word, configured name", `customer code=abc ${OPAQUE}`, pattern("abc")],
    ["first list item", `password:abc,${OPAQUE}`, pattern("abc")],
    ["end of a value", `password:${OPAQUE}abc`, pattern("abc")],
    ["name and prefix", `password:abc${OPAQUE}`, pattern("password:abc")],
    ["built-in pattern", `password:a@example.com/${OPAQUE}`],
    ["command substitution", `password=$(get ${OPAQUE})`],
    ["quotes inside a value", `password=a"b ${OPAQUE}"`],
    ["escaped space", `password=a\\ ${OPAQUE}`],
    ["second separator", `password== ${OPAQUE}`],
    ["overlapping assignments", `token=password = ${OPAQUE}`],
    ["quote that opens inside a value", `don't use password=a' ${OPAQUE}'`],
    ["quotes inside quotes", `'token = 'abc ${OPAQUE}''`],
    ["quotes inside quotes, joined", `"token = a"b ${OPAQUE}""`],
    ["name inside a value", `token=password: ${OPAQUE}`],
    ["quoted name inside a value", `token="password": ${OPAQUE}`],
  ]
  for (const [name, text, config = {}] of partial) {
    test(`blocks: ${name}`, () => {
      for (const value of [[text], { note: { text } }, { [text]: 1 }, { [text]: null }, { text: JSON.stringify({ [text]: 1 }) }]) {
        const result = run(`f({ a: 'x' }) ${JSON.stringify(value)} end`, config)
        expect(result.decision).toBe("BLOCK")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  test("a member name is judged by the text that is really sent", () => {
    for (const fragment of [
      JSON.stringify({ [`x\npassword=${OPAQUE}`]: 1 }), JSON.stringify({ [`x\tpassword=${OPAQUE}`]: null }),
      `{"pass\\u0077ord=${OPAQUE}":null}`,
      JSON.stringify({ text: JSON.stringify({ [`x\npassword=${OPAQUE}`]: 1 }) }),
    ]) {
      const result = run(`f({ a: 'x' }) ${fragment} end`)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("a name that is serialized again without escapes is redacted", () => {
    const result = run(`f({ a: 'x' }) {"pass\\u0077ord=${OPAQUE}":null,"t":"password=${OPAQUE}"} end`)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("complete replacement stays a redaction", () => {
    const cases: [unknown, Partial<AegisConfig>?][] = [
      [[`password=${OPAQUE}`]], [[`login --password=${OPAQUE} now`]], [[`password='${OPAQUE}' token="${OPAQUE}"`]],
      [[`line\npassword=${OPAQUE}\nnext`]], [[`mail a@example.com password=${OPAQUE}`]], [[`password=abc${OPAQUE}`], pattern("abc")],
      [[`token=${OPAQUE}== end`]], [[`run "login --password=${OPAQUE}" now`]], [[`'password=${OPAQUE}'`]],
      [[`password:${OPAQUE}`], pattern(OPAQUE)], [[`customer code: ${OPAQUE}`], pattern(OPAQUE)],
      [[`customer code: ${OPAQUE}`], pattern(`customer code: ${OPAQUE}`)],
      [{ [`password=${OPAQUE}`]: 1 }], [{ [`password=${OPAQUE}`]: 1 }, pattern("abc")], [{ password: `abc${OPAQUE}` }, pattern("abc")],
    ]
    for (const [value, config = {}] of cases) {
      const result = run(`f({ a: 'x' }) ${JSON.stringify(value)} end`, config)
      expect(result.decision).toBe("REDACT")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })
})

describe("Issue #27: names with more than one reading", () => {
  const code: Partial<AegisConfig> = { fieldRules: { "customer code": "BLOCK", customer_code: "REDACT" } }
  const places: Record<string, (name: string) => string> = {
    "after a candidate": (name) => `f({ a: 'x' }) ${name}: ${OPAQUE}`,
    "before a candidate": (name) => `${name} = '${OPAQUE}'; f({ a: 'x' })`,
    "parent of a candidate": (name) => `t\n${name}: ['${OPAQUE}']`,
    "string value": (name) => `f({ a: 'x' }) ${JSON.stringify([`${name}: ${OPAQUE}`])}`,
    "member name": (name) => `f({ a: 'x' }) ${JSON.stringify({ [`${name}: ${OPAQUE}`]: 1 })}`,
  }
  // Each name is sensitive in at least one reading of its backslashes.
  const ambiguous = String.raw`\token|C:\token|a\password|a\b\secret|\npass\word|\to\x6ben|\\\token|\\\\token|pass\word|
    \customer_code|\\customer_code|\ncustomer_code|\tcustomer code|\\tcustomer code|\x0acustomer code|customer\x20code|
    customer\ code|\"customer code\"|'\token'|"a\password"|'\customer_code'|['\token']|
    C:\work\customer co\144e|a\cus\164omer_code|a\customer code\ |a\\\\customer code\\"|\\t\157ken\"`.split("|").map((name) => name.trim())
  for (const name of ambiguous) {
    test(`blocks: ${name}`, () => {
      for (const build of Object.values(places)) {
        const result = run(build(name), code)
        expect(result.decision).toBe("BLOCK")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  test("a quoted key inside a candidate has the same readings", () => {
    for (const name of [String.raw`\token`, String.raw`a\token`, String.raw`\ncustomer_code`, String.raw`\\customer_code`]) {
      const result = run(`f({ '${name}': '${OPAQUE}' })`, code)
      expect(result.decision).toBe("BLOCK")
    }
  })

  test("names that are not sensitive in any reading stay allowed", () => {
    for (const name of String.raw`\note|\text|C:\work\note|\d\w|\\note|'\note'|"a\\b"|\tcustomer|customer\_name|a\nb|em\u0061il_to|\u3042note`.split("|")) {
      for (const build of Object.values(places)) expect(run(build(name), code).decision).toBe("ALLOW")
    }
    for (const text of [String.raw`f({ a: 'Enter\npassword now', b: '\token' })`, String.raw`f({ 'a\nb': 'x' })`,
      String.raw`f({ a: 'x' }) s.replace(/\token/g, "\n")`]) expect(run(text, code).decision).toBe("ALLOW")
  })

  test("a value that is completely replaced stays a redaction", () => {
    for (const value of [[String.raw`\token=${OPAQUE}`], [String.raw`C:\token=${OPAQUE} now`]]) {
      const result = run(`f({ a: 'x' }) ${JSON.stringify(value)} end`)
      expect(result.decision).toBe("REDACT")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("many backslashes stay bounded", () => {
    for (const unit of ["\\", "\\a", "\\t:", "\\\\x: ", "'\\a\\b\\c':", `${"\\a".repeat(60)}: `]) {
      const started = performance.now()
      run(`f({ a: 'x' }) ${unit.repeat(Math.floor(300_000 / unit.length))}: y`, code)
      expect(performance.now() - started).toBeLessThan(4_000)
    }
  })
})

describe("Issue #27: comments inside a classified candidate", () => {
  test("whole-text patterns still cover comments and spans crossing them", () => {
    const opaque = { customPatterns: { p: { pattern: OPAQUE, category: "synthetic" } } }
    const crossing = { customPatterns: { p: { pattern: "opaque \\*/ value7731", category: "synthetic" } } }
    expect(String(run(`x({ a: 1, /* ${OPAQUE} */ b: 2 })`, opaque).value)).not.toContain(OPAQUE)
    expect(String(run(`x({ a: 1, /* ${CANARY} */ b: 2 })`).value)).not.toContain(CANARY)
    expect(String(run("x({ a: 1, /* opaque */ value7731: 2 })", crossing).value)).not.toContain("value7731")
  })
  test("a comment cannot hide a field or lower BLOCK precedence", () => {
    expect(run(`x({ a: 1, /* n */ password: '${OPAQUE}' })`).decision).toBe("BLOCK")
    expect(run(`x({ a: 1, /* n */ code: '${OPAQUE}' })`, { fieldRules: { code: "BLOCK" } }).reason).toBe("NESTED_JSON_PARSE_FAILED")
  })
})

describe("escaped identifier keys", () => {
  const forms: Record<string, (name: string) => string> = {
    "four digits": (name) => name.replace("o", "\\u006f"),
    "braced": (name) => name.replace("o", "\\u{6f}"),
    "braced with leading zeros": (name) => name.replace("o", `\\u{${"0".repeat(40)}6f}`),
    "every character": (name) => [...name].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""),
  }
  const shapes: Record<string, (key: string) => string> = {
    "first key": (key) => `x({ ${key}: '${OPAQUE}' })`,
    "first key on a new line": (key) => `x({\n  ${key} : '${OPAQUE}'\n})`,
    "later key": (key) => `x({ a: 1, ${key}: '${OPAQUE}' })`,
    "nested key": (key) => `x({ a: { ${key}: '${OPAQUE}' } })`,
    "type member": (key) => `type T = { ${key}: '${OPAQUE}' | string }`,
    "source fence": (key) => fence("typescript", `x({ ${key}: '${OPAQUE}' })`),
  }
  for (const [form, escape] of Object.entries(forms)) {
    for (const [shape, build] of Object.entries(shapes)) {
      test(`${form}, ${shape}`, () => {
        expect(run(`Intro ${build(escape("password"))}`).decision).toBe("BLOCK")
        const custom = `Intro ${build(escape("code"))}`
        expect(run(custom, { fieldRules: { code: "REDACT" } }).decision).toBe("BLOCK")
        expect(run(custom, { fieldRules: { code: "BLOCK" } }).decision).toBe("BLOCK")
        expect(run(custom, { pathRules: { "**.code": "REDACT", code: "REDACT", "a.code": "REDACT" } }).decision).toBe("BLOCK")
      })
    }
  }

  test("a benign escaped first key does not hide a later field", () => {
    expect(run(`x({ n\\u0061me: 1, password: '${OPAQUE}' })`).decision).toBe("BLOCK")
  })
  test("names that collide after decoding do not classify", () => {
    expect(run(`x({ name: 'y', n\\u0061me: '${OPAQUE}' })`).decision).toBe("BLOCK")
  })
  test("malformed or non-identifier escapes fail closed", () => {
    for (const key of ["pass\\u00zzword", "pass\\u{}word", "pass\\u{110000}word", "pass\\u200bword", "\\u0031a", "pass\\u77"]) {
      expect(run(`x({ ${key}: '${OPAQUE}' })`).decision).toBe("BLOCK")
    }
  })
  test("benign escaped names stay unchanged", () => {
    for (const text of ["x({ n\\u0061me: 'y', caf\\u{e9}: 2 })", "type T = { n\\u0061me: string }"]) {
      expect(run(text)).toMatchObject({ decision: "ALLOW", value: text })
    }
  })
  test("valid JSON keys keep structured redaction", () => {
    const result = run(`x {"pass\\u0077ord":"${OPAQUE}","n\\u0061me":"y"}`)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })
})

describe("Issue #27: configured policy applies to classified candidates", () => {
  const literal = `f({ outer: { code: '${OPAQUE}' } })`
  const policies: Record<string, Partial<AegisConfig>> = {
    "field REDACT": { fieldRules: { code: "REDACT" } },
    "field BLOCK": { fieldRules: { code: "BLOCK" } },
    "column rule": { columnRules: { code: "REDACT" } },
    "path rule": { pathRules: { "outer.code": "REDACT" } },
    "path BLOCK": { pathRules: { "outer.code": "BLOCK" } },
    "wildcard segment": { pathRules: { "outer.*": "REDACT" } },
    "leading wildcard": { pathRules: { "*.code": "REDACT" } },
    "type member rule": { fieldRules: { outer: "REDACT" } },
    "deep wildcard": { pathRules: { "**": "REDACT" } },
    "content pattern": { customPatterns: { opaque: { pattern: OPAQUE, category: "synthetic" } } },
  }
  for (const [name, config] of Object.entries(policies)) {
    test(name, () => {
      const result = run(`Intro ${literal}`, config)
      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }
  test("source-specific fields and paths", () => {
    for (const source of [{ sensitiveFields: ["code"] }, { sensitivePaths: ["outer.code"] }, { sensitiveColumns: ["code"] }]) {
      const config = { sensitiveSources: { svc: { type: "json" as const, ...source } } }
      expect(run(`Intro ${literal}`, config, "svc").decision).toBe("BLOCK")
    }
  })
  test("a full-path wildcard also covers unnamed grammars", () => {
    for (const text of [ORDINARY["shell test"]!, ORDINARY["wiki link"]!, ORDINARY["DOT graph"]!]) {
      expect(run(`Intro.\n${text}`, { pathRules: { "**": "REDACT" } }).decision).toBe("BLOCK")
    }
  })
})

describe("Issue #27: numbered file listings", () => {
  const number = (text: string, first = 1) => text.split("\n").map((line, index) => `${first + index}: ${line}`).join("\n")

  for (const name of ["DOT graph", "tool signature", "TypeScript type members", "shell double test", "object with a plain comment"]) {
    test(`${name} stays unchanged`, () => {
      const text = `Read file guide.md\n${number(`Intro.\n${ORDINARY[name]}`, 98)}`
      const result = run(text)
      expect(result.decision).toBe("ALLOW")
      expect(result.value).toBe(text)
    })
  }

  test("structured or sensitive content stays blocked", () => {
    for (const text of [
      `{\n  "password": "${OPAQUE}"\n}`,
      `{\n  "note": ${OPAQUE}\n}`,
      `const a = {\n  id: 1,\n  password: '${OPAQUE}',\n}`,
      `const a = {\n  id: 1,\n  password:\n '${OPAQUE}',\n}`,
    ]) expect(run(`Read file x\n${number(text)}`).decision).toBe("BLOCK")
  })

  test("only consecutive numbers count as a prefix", () => {
    for (const second of [1, 3, 9]) {
      expect(run(`Read file x\n1: f({\n${second}:  a: '${OPAQUE}' })`).decision).toBe("BLOCK")
    }
    expect(run(`f({\n2: a: '${OPAQUE}' })`).decision).toBe("BLOCK")
  })
})

describe("Issue #27: shared budgets", () => {
  const limits = defaultConfig().limits
  test("depth", () => {
    const text = "f(" + "{ a: ".repeat(80) + "'x'" + " }".repeat(80) + ")"
    expect(run(text).reason).toBe("DEPTH_LIMIT")
  })
  test("work", () => {
    const text = "f([" + "'abcdefgh', ".repeat(200) + "])"
    expect(run(text).decision).toBe("ALLOW")
    expect(run(text, { limits: { ...limits, maxWorkBytes: text.length * 2 } }).reason).toBe("WORK_BUDGET_LIMIT")
  })
  test("many candidates on one long line stay linear", () => {
    const text = "x " + '{"a":1} padding text '.repeat(50_000)
    const started = performance.now()
    expect(run(text).decision).toBe("ALLOW")
    expect(performance.now() - started).toBeLessThan(3_000)
  })
  test("many candidates stay linear and allowed", () => {
    const text = "f({ a: 'x' }) and [[page]]\n".repeat(20_000)
    const started = performance.now()
    expect(run(text).decision).toBe("ALLOW")
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})

describe("shell parameter expansions with a default value", () => {
  const ORDINARY_EXPANSIONS = [
    "native `{env:NAME}` form on its own; `${env:VAR:-default}` defaults are not converted",
    "Use ${PORT:-3000} or {env:PORT:-3000}.",
    'echo "${XDG_CONFIG_HOME:-$HOME/.config}/app"',
    "curl ${BASE_URL:-http://localhost:8080}/health",
    "dir=${OUT:-}",
  ]

  for (const text of ORDINARY_EXPANSIONS) {
    test(`stays unchanged: ${text}`, () => {
      const result = run(text)
      expect(result.decision).toBe("ALLOW")
      expect(result.value).toBe(text)
      expect(new PolicyEngine(defaultConfig()).evaluate(text, { boundary: "http" }).decision).toBe("ALLOW")
    })
  }

  const UNSAFE: Record<string, string> = {
    "sensitive variable name": `\${PASSWORD:-${OPAQUE}}`,
    "sensitive variable name in env form": `{env:PASSWORD:-${OPAQUE}}`,
    "secret as the default": `\${MODE:-${CANARY}}`,
    "sensitive assignment in the default": `\${MODE:-password=${OPAQUE}}`,
    "sensitive field in the default": `\${MODE:-password: ${OPAQUE}}`,
    "sensitive field after an expansion": `\${PORT:-3000}\npassword: ${OPAQUE}`,
  }

  for (const [name, text] of Object.entries(UNSAFE)) {
    test(`does not expose a ${name}`, () => {
      const result = run(text)
      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
      expect(String(result.value)).not.toContain(CANARY)
    })
  }

  const STRICT: Record<string, string> = {
    "no dollar sign and no env prefix": "{PORT:-3000}",
    "nested braces": "${A:-{b}}",
    "quoted default": '${A:-"x"}',
    "multi-line default": "${A:-x\ny}",
  }

  for (const [name, text] of Object.entries(STRICT)) {
    test(`keeps the strict path for ${name}`, () => {
      expect(run(text).decision).toBe("BLOCK")
    })
  }
})
