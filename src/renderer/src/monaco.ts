import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import {
  conf as mysqlConf,
  language as mysqlLanguage
} from 'monaco-editor/languages/definitions/mysql/mysql'
import type { ChNames } from '../../shared/types'
import { EXTRA_KEYWORDS, FUNCTION_DOCS, functionSnippet } from '../../shared/mysqlReference'
import { completionContext, ORDER } from '../../shared/sqlContext'
import { loader } from '@monaco-editor/react'

// Use the bundled Monaco instead of the CDN copy (the CSP blocks remote scripts, and the app must work offline).
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

/** What the active connection knows about its schema; kept up to date by the active Workspace. */
export const completionSource = {
  databases: [] as string[],
  /** table -> columns, for the current database */
  columns: {} as Record<string, string[]>,
  /** stored procedures and functions of the current database */
  routines: [] as string[],
  /** "name" -> "name(IN a INT, OUT b VARCHAR(10))" for the current database's routines */
  signatures: {} as Record<string, string>,
  /** tables and views of any database, for `db.` completion (set by the active workspace) */
  /** the active ClickHouse connection's own keyword / function / type lists (null for MySQL) */
  ch: null as ChNames | null,
  tablesOf: (async () => []) as (db: string) => Promise<string[]>,
  /** columns of one table of the current database, asked for when the bulk list does not have it */
  columnsOf: (async () => []) as (table: string) => Promise<string[]>
}

// ClickHouse: MySQL's grammar plus what ClickHouse adds; the server's own lists are merged in on connect
monaco.languages.register({ id: 'clickhouse' })
monaco.languages.setLanguageConfiguration('clickhouse', mysqlConf)
const CH_EXTRA_KEYWORDS =
  `prewhere final sample settings format global totals array engine materialized
  partition ttl codec cluster tuple rollup cube limit by with fill interpolate qualify`.split(/\s+/)
function clickHouseTokens(names: ChNames | null): object {
  const base = mysqlLanguage as { keywords: string[]; builtinFunctions: string[] }
  return {
    ...(mysqlLanguage as object),
    keywords: [...new Set([...base.keywords, ...CH_EXTRA_KEYWORDS, ...(names?.keywords ?? [])])],
    builtinFunctions: [
      ...new Set([...base.builtinFunctions, ...Object.keys(names?.functions ?? {})])
    ]
  }
}
monaco.languages.setMonarchTokensProvider(
  'clickhouse',
  clickHouseTokens(null) as monaco.languages.IMonarchLanguage
)

/** Called when a ClickHouse connection becomes active: completion and highlighting use its lists. */
export function setClickHouseNames(names: ChNames | null): void {
  completionSource.ch = names
  if (names)
    monaco.languages.setMonarchTokensProvider(
      'clickhouse',
      clickHouseTokens(names) as monaco.languages.IMonarchLanguage
    )
}

const keywords: string[] = (mysqlLanguage as { keywords: string[] }).keywords
const functions: string[] = (mysqlLanguage as { builtinFunctions: string[] }).builtinFunctions
const NOT_ALIAS = new Set(
  'where on using join left right inner outer cross natural straight_join group order limit having union set values select as'.split(
    ' '
  )
)

/** alias/table name (lower case) -> table, from `FROM t a`, `JOIN t AS a` in the text */
function aliases(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(
    /\b(?:from|join|update|into)\s+(?:`?\w+`?\.)?`?(\w+)`?(?:\s+(?:as\s+)?`?(\w+)`?)?/gi
  )) {
    out[m[1].toLowerCase()] = m[1]
    if (m[2] && !NOT_ALIAS.has(m[2].toLowerCase())) out[m[2].toLowerCase()] = m[1]
  }
  return out
}

function findTable(name: string): string[] | undefined {
  const key = Object.keys(completionSource.columns).find(
    (t) => t.toLowerCase() === name.toLowerCase()
  )
  return key ? completionSource.columns[key] : undefined
}

const { Keyword, Function, Module, Struct, Field, Property, TypeParameter, Enum } =
  monaco.languages.CompletionItemKind

const completionProvider: monaco.languages.CompletionItemProvider = {
  triggerCharacters: ['.'],
  async provideCompletionItems(model, pos) {
    const word = model.getWordUntilPosition(pos)
    const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn)
    const before = model.getValueInRange(
      new monaco.Range(pos.lineNumber, 1, pos.lineNumber, word.startColumn)
    )
    const dotted = /`?(\w+)`?\.$/.exec(before)
    if (dotted) {
      const table = aliases(model.getValue())[dotted[1].toLowerCase()] ?? dotted[1]
      // the bulk column list may still be loading (or have failed): ask for this one table
      const loaded = findTable(table)
      const cols = loaded?.length ? loaded : await completionSource.columnsOf(table).catch(() => [])
      if (cols.length)
        return { suggestions: cols.map((c) => ({ label: c, kind: Field, insertText: c, range })) }
      // `db.` -> that database's tables and views
      const known = completionSource.databases.find(
        (d) => d.toLowerCase() === dotted[1].toLowerCase()
      )
      if (known) {
        const names = await completionSource.tablesOf(known).catch(() => [])
        return { suggestions: names.map((t) => ({ label: t, kind: Struct, insertText: t, range })) }
      }
      return { suggestions: [] }
    }
    // ClickHouse: engines after ENGINE =, formats after FORMAT, settings after SETTINGS
    const names = model.getLanguageId() === 'clickhouse' ? completionSource.ch : null
    if (model.getLanguageId() === 'clickhouse') {
      const pick = (list: string[], kind: monaco.languages.CompletionItemKind) => ({
        suggestions: list.map((l) => ({ label: l, kind, insertText: l, range }))
      })
      if (/\bengine\s*=?\s*\w*$/i.test(before) && names) return pick(names.engines, Enum)
      if (/\bformat\s+\w*$/i.test(before) && names) return pick(names.formats, Enum)
      if (/\bsettings\s+(?:\w+\s*=\s*[^,\s]+\s*,\s*)*\w*$/i.test(before) && names)
        return pick(names.settings, Property)
    }
    const tables = Object.keys(completionSource.columns)
    const cols = [...new Set(Object.values(completionSource.columns).flat())]
    const isCh = model.getLanguageId() === 'clickhouse'
    const kws = isCh ? clickHouseTokens(names) : null
    const kwList = isCh
      ? [...new Set((kws as { keywords: string[] }).keywords.map((k) => k.toUpperCase()))]
      : [...new Set([...keywords, ...EXTRA_KEYWORDS.map((k) => k.toUpperCase())])]
    // MySQL: the reference has signatures; the editor's own list adds the names the reference lacks
    const docs = new Map(FUNCTION_DOCS.map((f) => [f.name, f]))
    const fnEntries: { name: string; detail?: string; documentation?: string; snippet: string }[] =
      isCh
        ? Object.entries(names?.functions ?? {}).map(([name, syntax]) => ({
            name,
            detail: syntax || undefined,
            snippet: `${name}($0)`
          }))
        : [...new Set([...functions.map((f) => f.toUpperCase()), ...docs.keys()])].map((name) => {
            const d = docs.get(name)
            return d
              ? {
                  name,
                  detail: `${name}(${d.args})`,
                  documentation: d.description,
                  snippet: functionSnippet(d)
                }
              : { name, snippet: `${name}($0)` }
          })
    // what the cursor is after (FROM, SELECT, ON, ...) decides which kinds of names come first
    const rank = ORDER[completionContext(
      model.getValueInRange(new monaco.Range(1, 1, pos.lineNumber, word.startColumn))
    )]
    const asSnippet = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
    return {
      suggestions: [
        ...tables.map((t) => ({
          label: t,
          kind: Struct,
          insertText: t,
          range,
          sortText: rank.table + t
        })),
        ...cols.map((c) => ({
          label: c,
          kind: Field,
          insertText: c,
          range,
          sortText: rank.column + c
        })),
        ...completionSource.routines.map((r) => ({
          label: r,
          kind: Function,
          insertText: `${r}($0)`,
          insertTextRules: asSnippet,
          range,
          sortText: rank.routine + r
        })),
        ...completionSource.databases.map((d) => ({
          label: d,
          kind: Module,
          insertText: d,
          range,
          sortText: rank.database + d
        })),
        ...kwList.map((k) => ({
          label: k,
          kind: Keyword,
          insertText: k,
          range,
          sortText: rank.keyword + k
        })),
        ...fnEntries.map((f) => ({
          label: f.name,
          detail: f.detail,
          documentation: f.documentation,
          kind: Function,
          insertText: f.snippet,
          insertTextRules: asSnippet,
          range,
          sortText: rank.function + f.name
        })),
        ...(names?.types ?? []).map((t) => ({
          label: t,
          kind: TypeParameter,
          insertText: t,
          range,
          sortText: rank.type + t
        }))
      ]
    }
  }
}
monaco.languages.registerCompletionItemProvider('mysql', completionProvider)
monaco.languages.registerCompletionItemProvider('clickhouse', completionProvider)

// Common MySQL functions: shown by Ctrl+Shift+Space between the parentheses
const BUILTIN_SIGNATURES: Record<string, string> = {
  concat: 'CONCAT(str1, str2, ...)',
  concat_ws: 'CONCAT_WS(separator, str1, str2, ...)',
  ifnull: 'IFNULL(expr1, expr2)',
  nullif: 'NULLIF(expr1, expr2)',
  coalesce: 'COALESCE(value, ...)',
  if: 'IF(condition, value_if_true, value_if_false)',
  date_format: 'DATE_FORMAT(date, format)',
  str_to_date: 'STR_TO_DATE(str, format)',
  date_add: 'DATE_ADD(date, INTERVAL expr unit)',
  date_sub: 'DATE_SUB(date, INTERVAL expr unit)',
  datediff: 'DATEDIFF(expr1, expr2)',
  timestampdiff: 'TIMESTAMPDIFF(unit, datetime1, datetime2)',
  substring: 'SUBSTRING(str, pos[, len])',
  substr: 'SUBSTR(str, pos[, len])',
  left: 'LEFT(str, len)',
  right: 'RIGHT(str, len)',
  replace: 'REPLACE(str, from_str, to_str)',
  locate: 'LOCATE(substr, str[, pos])',
  trim: 'TRIM([BOTH|LEADING|TRAILING] [remstr FROM] str)',
  round: 'ROUND(X[, D])',
  truncate: 'TRUNCATE(X, D)',
  format: 'FORMAT(X, D[, locale])',
  cast: 'CAST(expr AS type)',
  convert: 'CONVERT(expr, type)',
  group_concat: 'GROUP_CONCAT([DISTINCT] expr [ORDER BY ...] [SEPARATOR str])',
  count: 'COUNT([DISTINCT] expr)',
  sum: 'SUM([DISTINCT] expr)',
  avg: 'AVG([DISTINCT] expr)',
  min: 'MIN(expr)',
  max: 'MAX(expr)',
  json_extract: 'JSON_EXTRACT(json_doc, path[, path] ...)',
  json_object: 'JSON_OBJECT([key, val[, key, val] ...])',
  json_unquote: 'JSON_UNQUOTE(json_val)',
  find_in_set: 'FIND_IN_SET(str, strlist)',
  lpad: 'LPAD(str, len, padstr)',
  rpad: 'RPAD(str, len, padstr)',
  instr: 'INSTR(str, substr)',
  regexp_replace: 'REGEXP_REPLACE(expr, pat, repl[, pos[, occurrence[, match_type]]])'
}

/** The function being called at the cursor: its name and which argument the cursor is in. */
function callAt(text: string): { name: string; arg: number } | null {
  let depth = 0
  let arg = 0
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i]
    if (c === ')') depth++
    else if (c === '(') {
      if (depth === 0) {
        const m = /([A-Za-z_][\w$]*)\s*$/.exec(text.slice(0, i))
        return m ? { name: m[1], arg } : null
      }
      depth--
    } else if (c === ',' && depth === 0) arg++
  }
  return null
}

const signatureProvider: monaco.languages.SignatureHelpProvider = {
  signatureHelpTriggerCharacters: ['(', ','],
  provideSignatureHelp(model, pos) {
    const before = model.getValueInRange(new monaco.Range(1, 1, pos.lineNumber, pos.column))
    const call = callAt(before)
    if (!call) return null
    const key = call.name.toLowerCase()
    const own = Object.keys(completionSource.signatures).find((n) => n.toLowerCase() === key)
    const chName =
      model.getLanguageId() === 'clickhouse'
        ? Object.keys(completionSource.ch?.functions ?? {}).find((n) => n.toLowerCase() === key)
        : undefined
    const label = chName
      ? completionSource.ch!.functions[chName]
      : own
        ? completionSource.signatures[own]
        : BUILTIN_SIGNATURES[key]
    if (!label) return null
    const inside = label.slice(label.indexOf('(') + 1, label.lastIndexOf(')'))
    const params = inside
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    return {
      value: {
        signatures: [
          { label, parameters: params.map((p) => ({ label: p })), activeParameter: call.arg }
        ],
        activeSignature: 0,
        activeParameter: Math.min(call.arg, Math.max(0, params.length - 1))
      },
      dispose() {
        // nothing to release
      }
    }
  }
}
monaco.languages.registerSignatureHelpProvider('mysql', signatureProvider)
monaco.languages.registerSignatureHelpProvider('clickhouse', signatureProvider)

// editor colours that match the app's light and dark skins
monaco.editor.defineTheme('sqlharbor-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: '2563eb', fontStyle: 'bold' },
    { token: 'comment', foreground: '94a3b8', fontStyle: 'italic' },
    { token: 'string', foreground: '0f766e' },
    { token: 'number', foreground: 'b45309' }
  ],
  colors: {
    'editor.background': '#ffffff',
    'editor.lineHighlightBackground': '#eff6ff',
    'editorLineNumber.foreground': '#94a3b8',
    'editorLineNumber.activeForeground': '#2563eb',
    'editorGutter.background': '#ffffff'
  }
})
monaco.editor.defineTheme('sqlharbor-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: '60a5fa', fontStyle: 'bold' },
    { token: 'comment', foreground: '64748b', fontStyle: 'italic' },
    { token: 'string', foreground: '5eead4' },
    { token: 'number', foreground: 'fbbf24' }
  ],
  colors: {
    'editor.background': '#121417',
    'editor.lineHighlightBackground': '#1a2233',
    'editorLineNumber.foreground': '#475569',
    'editorLineNumber.activeForeground': '#60a5fa',
    'editorGutter.background': '#121417'
  }
})

export { monaco }
