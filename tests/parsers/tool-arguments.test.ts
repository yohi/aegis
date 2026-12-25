import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/schema"
import type { AegisConfig } from "../../src/config/schema"
import { PolicyEngine } from "../../src/policies/engine"

const OPAQUE = "opaque-value-7731"
const CANARY = "AEGIS_FAKE_KEY_123456789"
const F = "\x60\x60\x60"

function run(body: unknown, config: Partial<AegisConfig> = {}) {
  return new PolicyEngine({ ...defaultConfig(), ...config })
    .evaluate(JSON.stringify(body), { boundary: "http", format: "json" })
}

/** Every position that holds the arguments of a tool call. */
const ENVELOPES: Record<string, (command: string) => unknown> = {
  "Responses function_call": (command) =>
    ({ input: [{ type: "function_call", name: "shell", arguments: JSON.stringify({ command }) }] }),
  "Responses custom_tool_call": (command) =>
    ({ input: [{ type: "custom_tool_call", name: "apply_patch", input: command }] }),
  "Chat Completions tool_calls": (command) =>
    ({ messages: [{ role: "assistant", tool_calls: [{ function: { name: "shell", arguments: JSON.stringify({ command }) } }] }] }),
  "Anthropic tool_use": (command) =>
    ({ messages: [{ role: "assistant", content: [{ type: "tool_use", name: "shell", input: { command } }] }] }),
  "Gemini functionCall": (command) =>
    ({ contents: [{ role: "model", parts: [{ functionCall: { name: "shell", args: { command } } }] }] }),
  "wrapped Gemini functionCall": (command) =>
    ({ request: { contents: [{ role: "model", parts: [{ functionCall: { name: "shell", args: { command } } }] }] } }),
}
const call = ENVELOPES["Responses function_call"]!

const UNPARSEABLE: Record<string, string> = {
  "case pattern": `case "$m" in *a*) if [ "$(printf '%s' "$m" | awk '{print NF}')" -gt 1 ]; then n=1; fi;; esac`,
  "grep character class": `grep -oE '"[A-Za-z][A-Za-z0-9_]*"[[:space:]]*:' | sort -u`,
  "jq filter": `jq -r '[.status // "?", .model // "?"] | @tsv'`,
  "awk brace": `awk '/SUMMARY/ {p=index($0,"{"); if (p) print substr($0,p)}' | sort`,
  "JavaScript body": `node -e "select({ features: { floor: 'fast' }, decision, })"`,
}

describe("unparseable text in tool call arguments", () => {
  for (const [envelope, wrap] of Object.entries(ENVELOPES)) {
    for (const [name, command] of Object.entries(UNPARSEABLE)) {
      test(`${envelope}: ${name} stays unchanged`, () => {
        const body = wrap(command)
        const result = run(body)
        expect(result.decision).toBe("ALLOW")
        expect(result.value).toBe(JSON.stringify(body))
      })
    }
  }

  const command = UNPARSEABLE["grep character class"]!

  test("content patterns still redact", () => {
    const result = run(call(`${command}; echo ${CANARY}`))
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(CANARY)
  })

  test("valid JSON inside unparseable text is still redacted", () => {
    const result = run(call(`f({ x: run(), y: {"password":"${OPAQUE}"} })`))
    expect(result.decision).not.toBe("ALLOW")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  const SENSITIVE: Record<string, string> = {
    "field inside the unparseable span": `f({ password: "${OPAQUE}", x: run() })`,
    "assignment after it": `${command}; password=${OPAQUE} run`,
    "field in a broken JSON object": `curl -d '{"token": "${OPAQUE}",}' host`,
    "field in an unclosed JSON object": `curl -d '{"password": "${OPAQUE}"`,
  }
  for (const [name, text] of Object.entries(SENSITIVE)) {
    test(`does not expose a ${name}`, () => {
      const result = run(call(text))
      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }

  const REFUSED: Record<string, string> = {
    "block comment": `'pass' /* c */ 'word'`,
    "line comment": `'pass' # c\n 'word'`,
  }
  for (const [name, key] of Object.entries(REFUSED)) {
    test(`a refused source object stays strict: key split by a ${name}`, () => {
      const result = run(call(`x = {'on': True, ${key}: '${OPAQUE}'}`))
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }

  test("a configured field rule still applies", () => {
    const result = run(call(`f({ internalCode: "${OPAQUE}", x: run() })`), { fieldRules: { internalcode: "REDACT" } })
    expect(result.decision).toBe("BLOCK")
  })

  test("duplicate keys stay blocked", () => {
    expect(run(call(`curl -d '{"a":1,"a":2}' host`)).decision).toBe("BLOCK")
  })

  test("a labelled JSON fence stays strict", () => {
    expect(run(call(`cat <<'E'\n${F}json\n{"a": run()}\n${F}\nE`)).decision).toBe("BLOCK")
  })

  test("broken arguments JSON stays blocked", () => {
    expect(run({ input: [{ type: "function_call", arguments: '{"command": ' }] }).decision).toBe("BLOCK")
  })

  test("a wildcard path rule keeps the strict path", () => {
    expect(run(call(command), { pathRules: { "**": "REDACT" } }).decision).toBe("BLOCK")
  })

  test("many unclosed braces stay bounded", () => {
    const started = performance.now()
    run(call(`{a: `.repeat(20000)))
    expect(performance.now() - started).toBeLessThan(6000)
  })
})

describe("text outside tool call arguments stays strict", () => {
  const broken = UNPARSEABLE["grep character class"]!
  const BODIES: Record<string, unknown> = {
    "message content": { input: [{ type: "message", role: "user", content: broken }] },
    "tool output": { input: [{ type: "function_call_output", output: broken }] },
    "look-alike call inside content": { input: [{ type: "message", role: "user",
      content: [{ type: "function_call", arguments: broken }] }] },
    "look-alike call inside a JSON string": { input: [{ type: "message", role: "user",
      content: JSON.stringify(call(broken)) }] },
    "text after a call": { input: [
      { type: "function_call", arguments: JSON.stringify({ command: broken }) },
      { type: "message", role: "user", content: broken },
    ] },
  }
  for (const [name, body] of Object.entries(BODIES)) {
    test(name, () => expect(run(body).decision).toBe("BLOCK"))
  }

  test("tool boundary values are unaffected", () => {
    const result = new PolicyEngine(defaultConfig()).evaluateValue(call(broken), { boundary: "tool" })
    expect(result.decision).toBe("BLOCK")
  })
})

describe("keys built by an expression in source objects", () => {
  const SOURCES: Record<string, (entry: string) => string> = {
    "source fence": (entry) => `${F}python\n{ on: run(), ${entry} }\n${F}`,
    "python assignment": (entry) => `x = {'on': True, ${entry}}`,
    "returned object": (entry) => `import x from "y"\nexport function f() {\n  return { n: run(), ${entry} }\n}`,
  }
  const KEYS: Record<string, string> = {
    "variable name": "[password]",
    "member name": "[Keys.password]",
    "joined literals": "['pass' + 'word']",
    "three literals": "['pa' + 'ss' + 'word']",
    "nested parentheses": "[('pa' + 'ss') + 'word']",
    "comment between literals": "['pass' /* ] */ + 'word']",
    "template expression": "[\x60pass${''}word\x60]",
    "concat call": "['pass'.concat('word')]",
    "join call": "[['pass', 'word'].join('')]",
    "parenthesized strings": "('pass' 'word')",
    "continued line": "'pass' \\\n 'word'",
    "escaped variable name": "[\\u0070assword]",
    "escaped member name": "[Keys.pass\\u0077ord]",
    "braced escape name": "[\\u{70}assword]",
    "escaped parenthesized name": "(\\u0070assword)",
  }
  for (const [source, wrap] of Object.entries(SOURCES)) {
    for (const [name, key] of Object.entries(KEYS)) {
      test(`${source}: does not expose a ${name}`, () => {
        for (const body of [call(wrap(`${key}: '${OPAQUE}'`)),
          { input: [{ type: "message", role: "user", content: wrap(`${key}: '${OPAQUE}'`) }] }]) {
          const result = run(body)
          expect(result.decision).not.toBe("ALLOW")
          expect(String(result.value)).not.toContain(OPAQUE)
        }
      })
    }
  }

  const PLAIN: Record<string, (entry: string) => string> = {
    "call argument": (entry) => `f({ on: run(), ${entry} })`,
    "heredoc": (entry) => `cat <<E\nd = dict(m={ on: run(), ${entry} })\nE`,
    "quoted script": (entry) => `node -e "f({ on: run(), ${entry} })"`,
  }
  const SPLIT: Record<string, string> = {
    ...KEYS,
    "block comment": "'pass' /* c */ 'word'",
    "line comment": "'pass' # c\n 'word'",
    "prefixed strings": "b'pass' b'word'",
  }
  for (const [place, wrap] of Object.entries(PLAIN)) {
    for (const [name, key] of Object.entries(SPLIT)) {
      test(`${place}: does not expose a ${name}`, () => {
        const result = run(call(wrap(`${key}: '${OPAQUE}'`)))
        expect(result.decision).not.toBe("ALLOW")
        expect(String(result.value)).not.toContain(OPAQUE)
      })
    }
  }

  test("many key positions stay bounded", () => {
    const started = performance.now()
    run(call(`f({ x: run() ${",//".repeat(50000)}`))
    run(call(`f({ x: run() ${",[".repeat(50000)}`))
    expect(performance.now() - started).toBeLessThan(6000)
  })

  const BENIGN: Record<string, string> = {
    "variable key": "[id]: 1",
    "joined key": "['user' + 'Name']: 1",
    "sensitive name in a value": "items: [password]",
    "sensitive name in an index": "v: ok ? map[password] : 0",
    "method signature": "login(password): void {}",
    "escaped variable key": "[\\u0069d]: 1",
  }
  for (const [name, entry] of Object.entries(BENIGN)) {
    test(`keeps a benign ${name}`, () => {
      const body = call(`${F}ts\n{ on: 1, ${entry} }\n${F}`)
      const result = run(body)
      expect(result.decision).toBe("ALLOW")
      expect(result.value).toBe(JSON.stringify(body))
    })
  }
})

describe("a computed key that opens an object", () => {
  const bodies = (text: string) => [call(text),
    { input: [{ type: "message", role: "user", content: text }] }]
  const LEAKS: Record<string, string> = {
    "variable name": `m={ [password]: '${OPAQUE}' }`,
    "joined literals": `m={ ['pass' + 'word']: "${OPAQUE}" }`,
    "parenthesized strings": `d = dict(m={ ('pass' 'word'): '${OPAQUE}' })`,
    "split strings": `m={ 'pass' /* c */ 'word': '${OPAQUE}' }`,
    "prefixed value": `m={ [password]: b'${OPAQUE}' }`,
    "value after a comment": `m={ [password]: /* c */ '${OPAQUE}' }`,
    "template value": `m={ [password]: \x60${OPAQUE}\x60 }`,
    "escaped quoted value": `sh -c "m={ [password]: \\"${OPAQUE}\\" }"`,
    "value far from the key": `m={ [password]:${" ".repeat(600)}'${OPAQUE}' }`,
    "escaped first character": `m={ [\\u0074oken]: '${OPAQUE}' }`,
    "escaped later character": `m={ [tok\\u0065n]: '${OPAQUE}' }`,
    "braced escape": `m={ [\\u{0000074}oken]: '${OPAQUE}' }`,
    "escaped name in a fence": `${F}ts\n{ on: 1, [\\u0074oken]: '${OPAQUE}' }\n${F}`,
    "many escapes before the name": `m={ [${"\\u0061".repeat(100_000)} + password]: '${OPAQUE}' }`,
  }
  for (const [name, text] of Object.entries(LEAKS)) {
    test(`does not expose a ${name}`, () => {
      for (const body of bodies(text)) {
        const result = run(body)
        expect(result.decision).not.toBe("ALLOW")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  // A script inside a string keeps the extra backslashes that its shell removes.
  const NESTED: Record<string, (slashes: string) => string> = {
    "computed key": (s) => `[${s}u0074oken]`,
    "braced escape": (s) => `[${s}u{74}oken]`,
    "later escape": (s) => `[tok${s}u0065n]`,
    "member name": (s) => `[Keys.${s}u0074oken]`,
    "parenthesized key": (s) => `(${s}u0074oken)`,
    "lone name": (s) => `${s}u0074oken`,
    "escaped quotes": (s) => `[\\"${s}u0074oken\\"]`,
    "escaped quotes without brackets": (s) => `\\"${s}u0074oken\\"`,
    "deeply escaped quotes without brackets": (s) => `\\\\\\"${s}u0074oken\\\\\\"`,
    "very deeply escaped quotes without brackets": (s) => `\\\\\\\\\\\\\\"${s}u0074oken\\\\\\\\\\\\\\"`,
  }
  for (const [name, key] of Object.entries(NESTED)) {
    test(`does not expose a ${name} behind repeated backslashes`, () => {
      for (const count of [2, 4, 8]) {
        const entry = `${key("\\".repeat(count))}: '${OPAQUE}'`
        for (const text of [`node -e "m={ ${entry} }"`, `node -e "f({ on: run(), ${entry} })"`,
          `${F}sh\nnode -e "m={ on: 1, ${entry} }"\n${F}`]) {
          for (const body of bodies(text)) {
            const result = run(body)
            expect(result.decision).not.toBe("ALLOW")
            expect(String(result.value)).not.toContain(OPAQUE)
          }
        }
      }
    })
  }

  test("keeps benign names behind repeated backslashes", () => {
    for (const body of bodies(`node -e "m={ \\\\u0069d: 'a', [\\\\u0069d]: 'b' }"`)) {
      expect(run(body).decision).toBe("ALLOW")
    }
  })

  test("a long run of backslashes stays bounded", () => {
    const started = performance.now()
    run({ input: [{ type: "message", role: "user", content: `m={ [${"\\".repeat(200_000)}]: '${OPAQUE}' }` }] })
    expect(performance.now() - started).toBeLessThan(6000)
  })

  const PADDING: Record<string, string> = {
    spaces: " ".repeat(600),
    "a block comment": `/*${"x".repeat(600)}*/`,
  }
  const PADDED: Record<string, (pad: string) => string> = {
    "computed key": (pad) => `[${pad}password]`,
    "parenthesized key": (pad) => `(${pad}password)`,
    "computed key padded before its closer": (pad) => `[password${pad}]`,
    "split strings": (pad) => `'pass'${pad}'word'`,
    "joined literals": (pad) => `['pass'${pad}+ 'word']`,
  }
  for (const [padding, pad] of Object.entries(PADDING)) {
    for (const [name, key] of Object.entries(PADDED)) {
      test(`does not expose a ${name} padded with ${padding}`, () => {
        for (const text of [`m={ ${key(pad)}: '${OPAQUE}' }`, `${F}ts\n{ on: 1, ${key(pad)}: '${OPAQUE}' }\n${F}`]) {
          for (const body of bodies(text)) {
            const result = run(body)
            expect(result.decision).not.toBe("ALLOW")
            expect(String(result.value)).not.toContain(OPAQUE)
          }
        }
      })
    }
  }

  test("does not expose a key behind a long string that holds closers", () => {
    for (const body of bodies(`m={ [("$)))${"x".repeat(600)}", password)]: '${OPAQUE}' }`)) {
      const result = run(body)
      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("repeated scans use the work budget", () => {
    const limits = { ...defaultConfig().limits, maxWorkBytes: 1024 * 1024 }
    const result = run({ input: [{ type: "message", role: "user", content: `see ${",[".repeat(5_000)}` }] }, { limits })
    expect(result.decision).toBe("BLOCK")
  })

  // Every unclosed group is read to the end, so one name is judged many times.
  test("judging a name does not slow down with the number of path rules", () => {
    const pathRules = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`zz.yy${i}`, "REDACT" as const]))
    const content = `\x60 ${",(q".repeat(2_000)}`
    const result = run({ input: [{ type: "message", role: "user", content }] }, { pathRules })
    expect(result.decision).toBe("ALLOW")
  }, 20_000)

  test("a path rule segment marks a computed key as sensitive in any case", () => {
    for (const body of bodies(`m={ [INTERNALCODE]: '${OPAQUE}' }`)) {
      expect(run(body, { pathRules: { "a.internalCode": "REDACT" } }).decision).toBe("BLOCK")
      expect(run(body, { pathRules: { "a.internalCode": "ALLOW" } }).decision).toBe("ALLOW")
    }
  })

  const LONG_BENIGN: Record<string, string> = {
    "long parenthesized prose": `see {x}, (${"word ".repeat(150)})`,
    "long nested JSON in prose": `see ${JSON.stringify({ a: [[1], Array(400).fill("v")] })}`,
    "long computed key": `m={ [${" ".repeat(600)}id]: 'abc' }`,
  }
  for (const [name, text] of Object.entries(LONG_BENIGN)) {
    test(`keeps a ${name}`, () => {
      for (const body of bodies(text)) expect(run(body).decision).toBe("ALLOW")
    })
  }

  test("does not expose a numeric value", () => {
    for (const body of bodies("m={ [password]: 73190245 }")) expect(run(body).decision).toBe("BLOCK")
  })

  const BENIGN: Record<string, string> = {
    "destructuring": "const { [token]: removed, ...rest } = cache",
    "variable value": "return { [token]: user }",
    "index signature": "type T = { [password: string]: number }",
    "called value": "m={ [password]: read() }",
    "benign name": "m={ [id]: 'abc' }",
  }
  for (const [name, text] of Object.entries(BENIGN)) {
    test(`keeps a ${name}`, () => {
      for (const body of bodies(text)) {
        const result = run(body)
        expect(result.decision).toBe("ALLOW")
        expect(result.value).toBe(JSON.stringify(body))
      }
    })
  }
})

describe("key expressions in escaped scripts and type declarations", () => {
  const BS = "\\"
  const user = (text: string) => ({ input: [{ type: "message", role: "user", content: text }] })
  const bodies = (text: string) => [call(text), user(text)]
  const quoted = (script: string) => script.replaceAll('"', `${BS}"`)
  const twiceQuoted = (script: string) => script.replaceAll('"', `${BS}${BS}"`)

  const KEYS: Record<string, string> = {
    "adjacent strings": `("tok" "en")`,
    "computed concatenation": `["tok" + "en"]`,
    "parenthesized concatenation": `("tok" + "en")`,
    "bare adjacent strings": `"tok" "en"`,
  }
  const LEAKS: Record<string, string> = {
    "python -c adjacent key": `python -c "d={(${BS}"api${BS}" ${BS}"_key${BS}"): ${BS}"${OPAQUE}${BS}"}"`,
    "python -c bare adjacent key": `python -c "d={${BS}"api${BS}" ${BS}"_key${BS}": ${BS}"${OPAQUE}${BS}"}"`,
    "call key after a written newline": `m={ok:1,${BS}n [f(token)]: '${OPAQUE}'}`,
    "call key after a written tab": `m={ok:1,${BS}t[f(token)]: '${OPAQUE}'}`,
    "nested Unicode escape in concatenation": `m={ok:1, ('tok' + '${BS}${BS}u0065n'): '${OPAQUE}' }`,
    "nested Unicode escape in adjacent strings": `python -c "m={ok:1, ('tok' '${BS}${BS}u0065n'): '${OPAQUE}'}"`,
    "bare concatenation after another key": `cfg = {'ok': True, 'tok' + 'en': '${OPAQUE}'}`,
    "bare concatenation on its own line": `cfg = {\n  'ok': True,\n  'api' + '_key': '${OPAQUE}',\n}`,
    "computed key that looks like a signature": `m={ [password]: "${OPAQUE}" }`,
  }
  for (const [name, key] of Object.entries(KEYS)) {
    const script = `m={ok:1, ${key}: "${OPAQUE}"}`
    LEAKS[`${name} escaped once`] = `node -e "${quoted(script)}"`
    LEAKS[`${name} escaped twice`] = `sh -c 'x "${twiceQuoted(script)}"'`
  }
  for (const [name, text] of Object.entries(LEAKS)) {
    test(`does not expose a ${name}`, () => {
      for (const body of bodies(text)) {
        const result = run(body)
        expect(result.decision).not.toBe("ALLOW")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  const BENIGN: Record<string, string> = {
    "string literal index signature": `type T = { [password: string]: "a" }`,
    "numeric literal index signature": "type T = { [token: string]: 0 | 1 }",
    "interface index signature": "interface T { [password : string]: 'on' | 'off' }",
    "escaped index signature": `node -e "type T = { [password: string]: ${BS}"a${BS}" }"`,
    "benign concatenation": "cfg = {'ok': True, 'us' + 'er': 'abc'}",
  }
  for (const [name, text] of Object.entries(BENIGN)) {
    test(`keeps a ${name}`, () => {
      for (const body of bodies(text)) {
        const result = run(body)
        expect(result.decision).toBe("ALLOW")
        expect(result.value).toBe(JSON.stringify(body))
      }
    })
  }

  test("a key expression inside a redacted value does not block", () => {
    const text = `see ${JSON.stringify({ password: "x={[token]: 'abc'}" })}`
    for (const suffix of ["", " and awk '{p=1; x()}'"]) {
      const result = run(call(text + suffix))
      expect(result.decision).toBe("REDACT")
      expect(String(result.value)).not.toContain("abc")
    }
  })

  test("a key expression inside a kept value still blocks", () => {
    const result = run(call(`see ${JSON.stringify({ note: "x={[token]: 'abc'}" })}`))
    expect(result.decision).toBe("BLOCK")
  })
})

/** Lines that all hold a delimiter look like a table, but their widths differ. */
const PSEUDO_TABLES: Record<string, string> = {
  "sed and awk pipes": "sed -i 's/| a | unknown |/| a | none |/' report.md\nawk '/^not ok|^# tests/ {print}' out.tap",
  "awk pattern naming pass": "sed -i 's/| a | b |/| a | c |/' r.md\nawk '/^not ok|^# pass|^# fail/ {print}' out.tap",
  "comma separated code": "print(a, b)\nrun(x, y, z, w)",
  "Markdown table being written": "cat <<'E' > r.md\n| a | b |\n|---|---|\nE\necho x | cat",
}

describe("text mistaken for a table in tool call arguments", () => {
  for (const [envelope, wrap] of Object.entries(ENVELOPES)) {
    for (const [name, command] of Object.entries(PSEUDO_TABLES)) {
      test(`${envelope}: ${name} stays unchanged`, () => {
        const body = wrap(command)
        const result = run(body)
        expect(result.decision).toBe("ALLOW")
        expect(result.value).toBe(JSON.stringify(body))
      })
    }
  }

  test("content patterns still redact", () => {
    const result = run(call(`${PSEUDO_TABLES["comma separated code"]}, ${CANARY}`))
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(CANARY)
  })

  test("a well formed table is still redacted by column", () => {
    const result = run(call(`id|password\n1|${OPAQUE}`))
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  const MALFORMED: Record<string, string> = {
    "pipe table": `id|password\n1|${OPAQUE}|extra`,
    "quoted CSV header": `"id","password"\n1,${OPAQUE},extra`,
    "table after a command line": `psql -c q | cat | wc\nid|token\n1|${OPAQUE}`,
  }
  for (const [name, text] of Object.entries(MALFORMED)) {
    test(`a malformed ${name} with a sensitive column stays blocked`, () => {
      expect(run(call(text)).decision).toBe("BLOCK")
    })
  }

  test("a configured column keeps the table strict", () => {
    const result = run(call(`id|internalCode\n1|${OPAQUE}|extra`), { columnRules: { internalcode: "REDACT" } })
    expect(result.decision).toBe("BLOCK")
  })

  test("a malformed table outside tool arguments stays blocked", () => {
    const body = { input: [{ type: "message", role: "user", content: PSEUDO_TABLES["sed and awk pipes"] }] }
    expect(run(body).decision).toBe("BLOCK")
  })

  test("a field ALLOW does not remove the protection of a built-in column name", () => {
    const config: Partial<AegisConfig> = { fieldRules: { pwd: "ALLOW" } }
    expect(run(call(`id|pwd\n1|${OPAQUE}|extra`), config).decision).toBe("BLOCK")
  })

  for (const decision of ["BLOCK", "REDACT"] as const) {
    test(`a column ALLOW does not override a field ${decision} in a malformed table`, () => {
      const config: Partial<AegisConfig> = {
        columnRules: { internalcode: "ALLOW" },
        fieldRules: { internalcode: decision },
      }
      expect(run(call(`id|internalCode\n1|${OPAQUE}|extra`), config).decision).toBe("BLOCK")
    })
  }

  test("a column ALLOW removes the protection of a built-in column name", () => {
    const result = run(call(`id|pwd\n1|${OPAQUE}|extra`), { columnRules: { pwd: "ALLOW" }, fieldRules: {} })
    expect(result.decision).toBe("ALLOW")
  })

  test("a bare carriage return ends a row when looking for sensitive columns", () => {
    const result = run(call(`id,secret_col\r1,${OPAQUE}\r2,"unclosed\nx,y`), {
      columnRules: { secret_col: "REDACT" },
    })
    expect(result.decision).toBe("BLOCK")
  })

  // One inspection of these tables fits the budget, two do not.
  const limits = { ...defaultConfig().limits, maxWorkBytes: 400_000 }
  const ROWS = "1,2\n".repeat(2000)

  test("a well formed table is inspected only once", () => {
    expect(run(call(`a,b\n${ROWS}`), { limits }).decision).toBe("ALLOW")
  })

  test("a malformed sensitive table reports its layout, not the budget", () => {
    const result = run(call(`id,password\n${ROWS}1,2,3\n`), { limits })
    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("TABLE_PARSE_FAILED")
  })
})
