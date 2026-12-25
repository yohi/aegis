import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/schema"
import type { AegisConfig } from "../../src/config/schema"
import { detectFormat } from "../../src/parsers/format"
import { REDACTED } from "../../src/parsers/markers"
import { PolicyEngine } from "../../src/policies/engine"

const OPAQUE = "opaque-value-7731"
const TABLE = `id|internalCode\n1|${OPAQUE}`

function run(content: string, config: Partial<AegisConfig> = {}) {
  const body = { input: [{ type: "message", role: "user", content }] }
  return new PolicyEngine({ ...defaultConfig(), ...config })
    .evaluate(JSON.stringify(body), { boundary: "http", format: "json" })
}

describe("field rules on table columns", () => {
  test("a field BLOCK blocks the column", () => {
    expect(run(TABLE, { fieldRules: { internalCode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  test("a field REDACT redacts the column", () => {
    const result = run(TABLE, { fieldRules: { internalcode: "REDACT" } })
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("the stricter of the column rule and the field rule wins", () => {
    const redacted = run(TABLE, { columnRules: { internalcode: "ALLOW" }, fieldRules: { internalcode: "REDACT" } })
    expect(redacted.decision).toBe("REDACT")
    const blocked = run(TABLE, { columnRules: { internalcode: "REDACT" }, fieldRules: { internalcode: "BLOCK" } })
    expect(blocked.decision).toBe("BLOCK")
  })

  test("a column ALLOW still removes the protection of a built-in name", () => {
    const result = run(`id|pwd\n1|${OPAQUE}`, { columnRules: { pwd: "ALLOW" }, fieldRules: {} })
    expect(result.decision).toBe("ALLOW")
  })

  test("a field ALLOW does not remove the protection of a built-in name", () => {
    const result = run(`id|pwd\n1|${OPAQUE}`, { fieldRules: { pwd: "ALLOW" } })
    expect(result.decision).toBe("REDACT")
  })
})

describe("tables with bare carriage returns", () => {
  test("are detected as tables", () => {
    expect(detectFormat("id,pwd\r1,x")).toBe("csv")
    expect(detectFormat("id|pwd\r1|x")).toBe("sql-table")
  })

  test("a carriage return inside a quoted cell keeps the table detected", () => {
    expect(detectFormat('id,note\n1,"x\ry"')).toBe("csv")
  })

  test("are redacted by column", () => {
    const result = run(`id,pwd\r1,${OPAQUE}`)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("inside bracketed prose are blocked like line feed tables", () => {
    expect(run(`[report] follows\nid,pwd\n1,${OPAQUE}`).decision).toBe("BLOCK")
    expect(run(`[report] follows\rid,pwd\r1,${OPAQUE}`).decision).toBe("BLOCK")
  })
})

describe("tables that follow prose", () => {
  const PROSE = "the report follows"

  function expectRedacted(content: string, config: Partial<AegisConfig> = {}) {
    const result = run(content, config)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  }

  for (const [name, content] of Object.entries({
    "CSV": `${PROSE}\nid,pwd\n1,${OPAQUE}`,
    "pipe": `${PROSE}\nid|pwd\n1|${OPAQUE}`,
    "bare CR": `${PROSE}\rid,pwd\r1,${OPAQUE}`,
    "quoted cell": `${PROSE}\n"id","pwd"\n"a,b","${OPAQUE}"`,
    "brace in the prose": `the {report} follows\nid,pwd\n1,${OPAQUE}`,
    "later row": `${PROSE}\nid,pwd\n1,\n2,${OPAQUE}\n\ndone, thanks, bye`,
  })) {
    test(`a ${name} table is redacted by column`, () => expectRedacted(content))
  }

  for (const [name, content] of Object.entries({
    "JSON cell before the column": `${PROSE}\nid,note,pwd\n1,{},${OPAQUE}\n2,x,${OPAQUE}`,
    "JSON cell after the column": `${PROSE}\nid,pwd,note\n1,a,{}\n2,${OPAQUE},x`,
    "array cell": `${PROSE}\nid,pwd\n1,[1]\n2,${OPAQUE}`,
  })) {
    test(`a table with a ${name} is redacted to the end`, () => expectRedacted(content))
  }

  test("a fenced table is counted once", () => {
    const fence = "\x60\x60\x60"
    const result = run(`${PROSE}\n${fence}csv\nid,pwd\n1,${OPAQUE}\n${fence}`)
    expect(result.findings).toHaveLength(1)
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("only the sensitive column and the prose are kept as they are", () => {
    const result = run(`${PROSE}, as asked\nid,pwd\n7,${OPAQUE}\n\nthe end`)
    const content = JSON.parse(String(result.value)).input[0].content as string
    expect(content.startsWith(`${PROSE}, as asked\nid,pwd\n7,`)).toBe(true)
    expect(content.endsWith("\n\nthe end")).toBe(true)
    expect(content).not.toContain(OPAQUE)
  })

  test("a configured column name with a space is recognized", () => {
    expectRedacted(`${PROSE}\nid,customer code\n1,${OPAQUE}`, { columnRules: { "customer code": "REDACT" } })
  })

  test("a BLOCK rule blocks", () => {
    const result = run(`${PROSE}\n${TABLE}`, { fieldRules: { internalcode: "BLOCK" } })
    expect(result.decision).toBe("BLOCK")
  })

  test("a row with another column count after a matching row blocks", () => {
    expect(run(`${PROSE}\nid,pwd\n1,x\n2,${OPAQUE},extra`).decision).toBe("BLOCK")
  })

  for (const [name, content] of Object.entries({
    "sentences with commas": "Hello\nPlease enter your email, password\nThen press enter, and wait",
    "header without rows": `${PROSE}\nid,pwd`,
    "row with another column count": `${PROSE}\nemail, password\nfirst, second, third`,
    "function signature": "Example\nfunction login(user, password)\n  return check(user, password)",
    "import list": "import {\n  token,\n  session,\n} from './auth'",
    "no sensitive column": `${PROSE}\nid,name\n1,alice`,
  })) {
    test(`${name} stays unchanged`, () => {
      expect(run(content).decision).toBe("ALLOW")
    })
  }

  test("a column ALLOW is kept", () => {
    const content = `${PROSE}\nid,pwd\n1,${OPAQUE}`
    expect(run(content, { columnRules: { pwd: "ALLOW" }, fieldRules: {} }).decision).toBe("ALLOW")
  })

  test("a database source does not take column names from prose", () => {
    const config: AegisConfig = {
      ...defaultConfig(),
      sensitiveSources: { users: { type: "database", allowlist: ["id", "pwd"] } },
    }
    const result = new PolicyEngine(config)
      .evaluateValue({ id: 1, note: `${PROSE}\nid,pwd\n1,${OPAQUE}` }, { sourceId: "users" })
    expect(result.decision).toBe("BLOCK")
  })
})

describe("Markdown tables that follow prose", () => {
  const PROSE = "the report follows"

  function content(text: string, config: Partial<AegisConfig> = {}) {
    const result = run(text, config)
    return { decision: result.decision, text: JSON.parse(String(result.value)).input[0].content as string }
  }

  test("redacts the column and keeps the frame and the separator row", () => {
    const table = (cell: string) => `${PROSE}\n\n| id | pwd |\n|----|:---:|\n| 1 |${cell}|\n\ndone`
    expect(content(table(` ${OPAQUE} `))).toEqual({ decision: "REDACT", text: table(REDACTED) })
  })

  test("keeps the separator row of a table without outer pipes", () => {
    const table = (cell: string) => `${PROSE}\nid | pwd\n---|---\n1 |${cell}`
    expect(content(table(` ${OPAQUE}`))).toEqual({ decision: "REDACT", text: table(REDACTED) })
  })

  for (const [name, text] of Object.entries({
    "without a separator row": `${PROSE}\n|id|pwd|\n|1|${OPAQUE}|`,
    "with a header of several words": `${PROSE}\n| id | User password |\n|---|---|\n| 1 | ${OPAQUE} |`,
    "with an escaped pipe": `${PROSE}\n| note | pwd |\n|---|---|\n| a \\| b | ${OPAQUE} |`,
    "without trailing pipes": `${PROSE}\n| id | pwd\n|---|---\n| 1 | ${OPAQUE}`,
    "that is indented": `${PROSE}\n  | id | pwd |\n  |---|---|\n  | 1 | ${OPAQUE} |`,
    "with CRLF": `${PROSE}\r\n| id | pwd |\r\n|---|---|\r\n| 1 | ${OPAQUE} |`,
  })) {
    test(`redacts a table ${name}`, () => {
      const result = content(text)
      expect(result.decision).toBe("REDACT")
      expect(result.text).not.toContain(OPAQUE)
    })
  }

  // Without a separator row, the first data row is what proves the table.
  for (const [name, table] of Object.entries({
    "in the protected cell": (cell: string) => `user | password\nalice |${cell}`,
    "in a framed protected cell": (cell: string) => `| user | password |\n| alice |${cell}|`,
    "in another cell": (cell: string) => `| user | password |\n| a\\|b |${cell}|`,
  })) {
    test(`redacts a table without a separator row with an escaped pipe ${name}`, () => {
      const text = (cell: string) => `${PROSE}\n${table(cell)}`
      expect(content(text(" p\\|ss "))).toEqual({ decision: "REDACT", text: text(REDACTED) })
    })
  }

  test("a BLOCK rule blocks without a separator row with an escaped pipe", () => {
    const text = `${PROSE}\n| user | internalCode |\n| a\\|b | ${OPAQUE} |`
    expect(run(text, { fieldRules: { internalcode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  // The row is one cell, so the layout stays ambiguous and fails closed.
  test("a first row that only matches by counting an escaped pipe blocks", () => {
    expect(run(`${PROSE}\nuser | password\nalice \\| ${OPAQUE}`).decision).toBe("BLOCK")
  })

  // Without a separator row, outer pipes or a later row can prove the table
  // when the first data row has another column count.
  for (const [name, text] of Object.entries({
    "outer pipes and a short first row": `${PROSE}\n| user | password |\n| alice |\n| bob | ${OPAQUE} |`,
    "outer pipes and a long only row": `${PROSE}\n| user | password |\n| alice | x | ${OPAQUE} |`,
    "a later matching pipe row": `${PROSE}\nuser | password\nalice | x | y\nbob | ${OPAQUE}`,
    "a later matching comma row": `${PROSE}\nid,pwd\n1,x,extra\n2,${OPAQUE}`,
    "a later matching row of a second header": `${PROSE}\nid,pwd\nid,pwd,note\na,b,c,d\n2,x,${OPAQUE}`,
  })) {
    test(`a mismatched first row blocks with ${name}`, () => {
      expect(run(text).decision).toBe("BLOCK")
    })
  }

  for (const [name, text] of Object.entries({
    "a line without outer pipes": `${PROSE}\n| user | password |\nsee a | b | c`,
    "a matching row after the block ends": `${PROSE}\nid,pwd\n1, x, extra\ndone\n2,x`,
    "a matching row after a line without the delimiter": `${PROSE}\nid,pwd\ndone\n2,x`,
  })) {
    test(`${name} does not prove a table`, () => {
      expect(run(text).decision).toBe("ALLOW")
    })
  }

  test("a BLOCK rule blocks", () => {
    const text = `${PROSE}\n| id | internalCode |\n|---|---|\n| 1 | ${OPAQUE} |`
    expect(run(text, { fieldRules: { internalcode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  test("a row with another column count blocks", () => {
    expect(run(`${PROSE}\n| id | pwd |\n|---|---|\n| 1 | ${OPAQUE} | extra |`).decision).toBe("BLOCK")
  })

  for (const [name, text] of Object.entries({
    "no protected column": `${PROSE}\n| id | name |\n|---|---|\n| 1 | alice |`,
    "a union type": `type Key =\n  | "password"\n  | "token"`,
    "a continued pipeline": `run it:\n  | grep token | wc\n  | sort | uniq`,
  })) {
    test(`${name} stays unchanged`, () => {
      expect(run(text).decision).toBe("ALLOW")
    })
  }
})

describe("quoted cells and outer pipes in tables", () => {
  const PROSE = "the report follows"

  function expectHidden(text: string, config: Partial<AegisConfig> = {}) {
    const result = run(text, config)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  }

  for (const [name, text] of Object.entries({
    "a later row": `${PROSE}\nuser,pwd\nalice,x\n"bob\njones",${OPAQUE}\ncarol,${OPAQUE}`,
    "the first row": `${PROSE}\nuser,pwd\n"bob\njones",${OPAQUE}`,
    "a cell of three lines": `${PROSE}\nuser,pwd\n"a\n\nc",${OPAQUE}`,
    "a cell after the column": `${PROSE}\npwd,user\n${OPAQUE},"bob\njones"\n${OPAQUE},carol`,
    "a row with CRLF": `${PROSE}\r\nuser,pwd\r\n"bob\r\njones",${OPAQUE}`,
    "a table without prose": `user,pwd\n"bob\njones",${OPAQUE}\ncarol,${OPAQUE}`,
  })) {
    test(`a line break in a quoted cell of ${name} keeps the table`, () => expectHidden(text))
  }

  for (const [name, text] of Object.entries({
    "an open quote with a delimiter": `${PROSE}\nuser,pwd\n"bob,${OPAQUE}`,
    "an open quote without a delimiter": `${PROSE}\nuser,pwd\n"bob\n${OPAQUE}`,
    "a later matching row after a long row": `${PROSE}\nuser,pwd\n"bob\njones",x,extra\ncarol,${OPAQUE}`,
  })) {
    test(`${name} blocks`, () => {
      expect(run(text).decision).toBe("BLOCK")
    })
  }

  test("quoted lines after a table stay prose", () => {
    const result = run(`${PROSE}\nuser,pwd\nalice,${OPAQUE}\n"a saying\nof two lines"`)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).toContain("of two lines")
  })

  for (const [name, text] of Object.entries({
    "with a separator row": `${PROSE}\nuser | pwd |\n--- | --- |\nalice | ${OPAQUE} |`,
    "without a separator row": `${PROSE}\nuser | pwd |\nalice | ${OPAQUE} |`,
    "on the header only": `${PROSE}\nuser | pwd |\n--- | ---\nalice | ${OPAQUE}`,
  })) {
    test(`a table with only trailing pipes ${name} is redacted`, () => expectHidden(text))
  }

  test("a mismatched first row blocks with trailing pipes", () => {
    expect(run(`${PROSE}\nuser | pwd |\nalice |\nbob | ${OPAQUE} |`).decision).toBe("BLOCK")
  })

  for (const header of [`"last, first",pwd`, `"first name",pwd`]) {
    test(`a quoted header ${header} is a column label`, () => {
      expectHidden(`${PROSE}\n${header}\n"Doe, Jane",${OPAQUE}`)
    })
  }

  test("a rule applies to a quoted header with a comma", () => {
    expectHidden(`${PROSE}\n"last, first",id\n"${OPAQUE}",1`, { columnRules: { "last, first": "REDACT" } })
  })
})

describe("headers with line breaks and framed whole-text tables", () => {
  function expectHidden(text: string, config: Partial<AegisConfig> = {}) {
    const result = run(text, config)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  }

  for (const [name, text] of Object.entries({
    "after prose": `report\n"user\nname",pwd\nbob,${OPAQUE}`,
    "with CRLF": `report\r\n"user\r\nname",pwd\r\nbob,${OPAQUE}`,
    "of three lines": `report\n"a\n\nb",pwd\nbob,${OPAQUE}`,
    "after the column": `report\npwd,"user\nname"\n${OPAQUE},bob`,
    "without prose": `"user\nname",pwd\nbob,${OPAQUE}`,
    "without prose, beside a header of several words": `"user\nname",User Data,pwd\nbob,x,${OPAQUE}`,
  })) {
    test(`a header with a line break ${name} keeps the table`, () => expectHidden(text))
  }

  test("a rule applies to a header with a line break", () => {
    expectHidden(`report\n"internal\ncode",id\n${OPAQUE},1`, { columnRules: { "internal\ncode": "REDACT" } })
  })

  test("quoted prose before a table does not hide it", () => {
    expectHidden(`"a saying\nof two lines"\nuser,pwd\nbob,${OPAQUE}`)
  })

  for (const [name, table] of Object.entries({
    "trailing pipes": (cell: string) => `user | pwd |\n--- | --- |\nalice |${cell}|`,
    "outer pipes": (cell: string) => `| user | pwd |\n|---|---|\n| alice |${cell}|`,
    "leading pipes": (cell: string) => `| user | pwd\n|---|---\n| alice |${cell}`,
  })) {
    test(`a whole-text table with ${name} is redacted in place`, () => {
      const result = run(table(` ${OPAQUE} `))
      expect(result.decision).toBe("REDACT")
      expect(JSON.parse(String(result.value)).input[0].content).toBe(table(REDACTED))
    })
  }

  test("a whole-text framed table keeps an escaped pipe", () => {
    expectHidden(`| note | pwd |\n|---|---|\n| a \\| b | ${OPAQUE} |`)
  })

  for (const [name, text] of Object.entries({
    "an extra cell": `| user | pwd |\n| alice | x | ${OPAQUE} |`,
    "an unnamed column": `|| pwd |\n|| ${OPAQUE} |`,
  })) {
    test(`a whole-text framed table with ${name} blocks`, () => {
      expect(run(text).decision).toBe("BLOCK")
    })
  }
})

describe("a first row with another column count and no other proof of a table", () => {
  const PROSE = "the report follows"

  for (const [name, table] of Object.entries({
    "with an extra cell": `id,pwd\n1,x,${OPAQUE}`,
    "with a missing cell": `id,user,pwd\n1,${OPAQUE}`,
    "with a quoted value": `user,pwd\n"Doe, Jane",x,${OPAQUE}`,
    "with a line break in a quoted value": `user,pwd\n"bob\njones",${OPAQUE},extra`,
    "in a pipe table": `user | pwd\nalice | x | ${OPAQUE}`,
    "under a framed header": `| user | pwd |\nalice | x | ${OPAQUE}`,
    "after a separator row of another width": `user | pwd\n---|---|---\nalice | ${OPAQUE}`,
  })) {
    test(`a row of values ${name} blocks`, () => {
      expect(run(`${PROSE}\n${table}`).decision).toBe("BLOCK")
    })
  }

  for (const [name, table] of Object.entries({
    "a spaced list": "email, password\nfirst, second, third",
    "a sentence with a comma": "email,password\nclick the link,then wait,ok",
    "quoted words in a spaced list": `user,pwd\n"a", "b", "c"`,
    "a sentence with pipes": "user | pwd\nsee a | b | c",
  })) {
    test(`${name} does not prove a table`, () => {
      expect(run(`${PROSE}\n${table}`).decision).toBe("ALLOW")
    })
  }
})

describe("framed whole text with more than one table", () => {
  const first = "| id | name |\n|---|---|\n| 1 | alice |"
  const second = `| user | pwd |\n|---|---|\n| bob | ${OPAQUE} |`

  test("each table after a blank line is read by its own header", () => {
    const result = run(`${first}\n\n${second}`)
    expect(result.decision).toBe("REDACT")
    expect(JSON.parse(String(result.value)).input[0].content).toBe(`${first}\n\n${second.replace(` ${OPAQUE} `, REDACTED)}`)
  })

  for (const [name, text] of Object.entries({
    "a second table without a blank line": `${first}\n${second}`,
    "a second block without a separator row": `${first}\n\n| user | pwd |\n| bob | ${OPAQUE} |`,
    "rows after a blank line": `| user | pwd |\n|---|---|\n| a | x |\n\n| b | ${OPAQUE} |`,
  })) {
    test(`${name} blocks`, () => {
      expect(run(text).decision).toBe("BLOCK")
    })
  }
})

describe("whole text with a second table after a blank line", () => {
  function content(text: string, config: Partial<AegisConfig> = {}) {
    const result = run(text, config)
    return { decision: result.decision, text: JSON.parse(String(result.value)).input[0].content as string }
  }

  for (const [name, table] of Object.entries({
    "CSV": (cell: string) => `id,name\n1,alice\n\nuser,pwd\nbob,${cell}`,
    "CSV with CRLF": (cell: string) => `id,name\r\n1,alice\r\n\r\nuser,pwd\r\nbob,${cell}`,
    "pipe": (cell: string) => `id|name\n1|alice\n\nuser|pwd\nbob|${cell}`,
    "pipe with a separator row": (cell: string) => `id|name\n1|alice\n\nUser Name|pwd\n---|---\nbob|${cell}`,
    "fenced CSV": (cell: string) => `\x60\x60\x60csv\nid,name\n1,alice\n\nuser,pwd\nbob,${cell}\n\x60\x60\x60`,
  })) {
    test(`a ${name} table is redacted by its own header`, () => {
      expect(content(table(OPAQUE))).toEqual({ decision: "REDACT", text: table(REDACTED) })
    })
  }

  for (const [name, table] of Object.entries({
    "CSV": (cell: string) => `id,name\n1,alice\n\nFirst Name,pwd\nbob,${cell}`,
    "pipe": (cell: string) => `id|name\n1|alice\n\nFirst Name|pwd\nbob|${cell}`,
  })) {
    test(`a later ${name} header with a spaced column name protects its columns`, () => {
      expect(content(table(OPAQUE))).toEqual({ decision: "REDACT", text: table(REDACTED) })
    })
  }

  test("a BLOCK rule of a later header with a spaced column name blocks", () => {
    const text = `id,name\n1,alice\n\nFirst Name,internalCode\n2,${OPAQUE}`
    expect(run(text, { fieldRules: { internalcode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  for (const [name, table] of Object.entries({
    "CSV": (cell: string) => `id,pwd\r\n1,${cell}\r\n2,${cell}\r\n`,
    "pipe": (cell: string) => `id|pwd\r\n1|${cell}\r\n2|${cell}\r\n`,
    "framed pipe": (cell: string) => `| id | pwd |\r\n|---|---|\r\n| 1 |${cell}|\r\n| 2 |${cell}|`,
    "CSV after prose": (cell: string) => `report\r\nid,pwd\r\n1,${cell}\r\n2,${cell}\r\n`,
  })) {
    test(`redacting the last column of a ${name} table keeps CRLF`, () => {
      expect(content(table(OPAQUE))).toEqual({ decision: "REDACT", text: table(REDACTED) })
    })
  }

  test("a second header that swaps the columns protects both layouts", () => {
    const result = content(`user,pwd\nbob,${OPAQUE}\n\npwd,user\n${OPAQUE},carol`)
    expect(result.decision).toBe("REDACT")
    expect(result.text).not.toContain(OPAQUE)
  })

  test("rows after another blank line stay protected", () => {
    const result = content(`id,name\n1,alice\n\nuser,pwd\nbob,x\n\ncarol,${OPAQUE}`)
    expect(result.decision).toBe("REDACT")
    expect(result.text).not.toContain(OPAQUE)
  })

  test("a data row that names a column does not end the first protection", () => {
    const result = content(`id,pwd\n1,x\n\n2,token\n3,${OPAQUE}`)
    expect(result.decision).toBe("REDACT")
    expect(result.text).not.toContain(OPAQUE)
  })

  test("a BLOCK rule of the second table blocks", () => {
    const text = `id,name\n1,alice\n\nid,internalCode\n2,${OPAQUE}`
    expect(run(text, { fieldRules: { internalcode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  test("rows after a blank line without a second header stay as they are", () => {
    expect(run(`id,name\n1,alice\n\n2,${OPAQUE}`).decision).toBe("ALLOW")
  })
})

describe("an escaped pipe at the end of the line under a trailing pipe header", () => {
  for (const [name, text] of Object.entries({
    "prose with several escaped pipes": "report\nuser | pwd |\nsee the \\| x \\| y \\|",
    "prose under a wider header": "report\nid | user | pwd |\ntype a \\|",
  })) {
    test(`${name} does not prove a table`, () => {
      expect(run(text).decision).toBe("ALLOW")
    })
  }

  // The line matches the header only by counting the escaped pipe, so the
  // layout stays ambiguous. The outer pipes play no part in this.
  test("a line that matches a two column header by that count blocks", () => {
    expect(run("report\nuser | pwd |\ntype a \\|").decision).toBe("BLOCK")
  })

  test("a row whose last cell ends with an escaped pipe is redacted", () => {
    const result = run(`report\nuser | pwd |\nalice | ${OPAQUE}\\|`)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })
})
