import type * as Monaco from 'monaco-editor';
import type { CompletionContextData } from './turtle-completions';
import { registerTurtleLanguage } from './turtle-language';

export const SPARQL_LANGUAGE_ID = 'sparql';

let sparqlRegistered = false;

export const SPARQL_KEYWORDS = [
  'SELECT',
  'CONSTRUCT',
  'DESCRIBE',
  'ASK',
  'WHERE',
  'GRAPH',
  'FROM',
  'NAMED',
  'OPTIONAL',
  'FILTER',
  'UNION',
  'BIND',
  'VALUES',
  'MINUS',
  'SERVICE',
  'ORDER',
  'BY',
  'ASC',
  'DESC',
  'GROUP',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'DISTINCT',
  'REDUCED',
  'AS',
  'EXISTS',
  'NOT',
  'IN',
  'UNDEF',
  'PREFIX',
  'BASE',
  'INSERT',
  'DELETE',
  'DATA',
  'CLEAR',
  'DROP',
  'CREATE',
  'LOAD',
  'COPY',
  'MOVE',
  'ADD',
  'WITH',
  'USING',
  'SILENT',
  'DEFAULT',
  'ALL',
  'INTO',
  'TO',
];

export const SPARQL_FUNCTIONS = [
  'COUNT',
  'SUM',
  'MIN',
  'MAX',
  'AVG',
  'SAMPLE',
  'GROUP_CONCAT',
  'SEPARATOR',
  'COALESCE',
  'IF',
  'BOUND',
  'STR',
  'LANG',
  'LANGMATCHES',
  'DATATYPE',
  'IRI',
  'URI',
  'BNODE',
  'CONCAT',
  'STRLEN',
  'SUBSTR',
  'UCASE',
  'LCASE',
  'STRSTARTS',
  'STRENDS',
  'CONTAINS',
  'STRBEFORE',
  'STRAFTER',
  'REGEX',
  'REPLACE',
  'ISIRI',
  'ISURI',
  'ISBLANK',
  'ISLITERAL',
  'ISNUMERIC',
  'SAMETERM',
  'NOW',
];

export const SPARQL_MONARCH_TOKENS: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.sparql',
  ignoreCase: true,

  keywords: SPARQL_KEYWORDS,
  builtins: SPARQL_FUNCTIONS,

  tokenizer: {
    root: [
      // Single-line comments
      [/#.*$/, 'comment'],

      // Full IRIs <https://...>
      [/<[^<>"{}|^`\\\s]*>/, 'string.iri'],

      // SPARQL variables (?var, $var)
      [/[?$][A-Za-z0-9_]+/, 'variable'],

      // Triple-quoted strings
      [/"""/, { token: 'string.quote', bracket: '@open', next: '@tripleDoubleString' }],
      [/'''/, { token: 'string.quote', bracket: '@open', next: '@tripleSingleString' }],

      // Single-line strings
      [/"([^"\\]|\\.)*"/, 'string'],
      [/'([^'\\]|\\.)*'/, 'string'],

      // Datatype marker ^^ and language tag @en
      [/\^\^/, 'operator'],
      [/@[a-zA-Z]+(?:-[a-zA-Z0-9]+)*/, 'attribute.lang'],

      // Blank node labels _:b0
      [/_:[A-Za-z0-9_.-]+/, 'variable.blank'],

      // Prefixed names (CURIEs)
      [/([A-Za-z][A-Za-z0-9._-]*)?:([A-Za-z0-9_][A-Za-z0-9._-]*)?/, 'type.curie'],

      // Numeric literals
      [/[+-]?\d+\.\d+(?:[eE][+-]?\d+)?/, 'number.float'],
      [/[+-]?\d+(?:[eE][+-]?\d+)?/, 'number'],

      // Keywords, built-in aggregates/functions, booleans, and `a`
      [
        /[A-Za-z_][A-Za-z0-9_]*/,
        {
          cases: {
            '@keywords': 'keyword',
            '@builtins': 'keyword.builtin',
            '^(?:a|true|false)$': 'keyword',
            '@default': 'identifier',
          },
        },
      ],

      // Brackets
      [/[{}()[\]]/, '@brackets'],

      // Operators & property paths (+, *, ?, /, |, ^, =, !=, <=, >=, &&, ||)
      [/&&|\|\||!=|<=|>=|[=<>!+\-*/|^]/, 'operator'],

      // Statement punctuation
      [/[;,.]/, 'delimiter'],

      // Whitespace
      [/\s+/, 'white'],
    ],

    tripleDoubleString: [
      [/[^"\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"""/, { token: 'string.quote', bracket: '@close', next: '@pop' }],
      [/"/, 'string'],
    ],

    tripleSingleString: [
      [/[^'\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/'''/, { token: 'string.quote', bracket: '@close', next: '@pop' }],
      [/'/, 'string'],
    ],
  },
};

export const SPARQL_LANGUAGE_CONFIG: Monaco.languages.LanguageConfiguration = {
  comments: {
    lineComment: '#',
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
    ['<', '>'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '<', close: '>' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '<', close: '>' },
    { open: '"', close: '"' },
  ],
};

export function registerSparqlLanguage(monaco: typeof Monaco): void {
  // Ensure Horizon Light/Dark themes (which include both .ttl and .sparql rules) exist
  registerTurtleLanguage(monaco);

  if (sparqlRegistered) return;
  sparqlRegistered = true;

  monaco.languages.register({
    id: SPARQL_LANGUAGE_ID,
    extensions: ['.rq', '.sparql'],
    aliases: ['SPARQL', 'sparql', 'SPARQL 1.1'],
    mimetypes: ['application/sparql-query'],
  });

  monaco.languages.setMonarchTokensProvider(SPARQL_LANGUAGE_ID, SPARQL_MONARCH_TOKENS);
  monaco.languages.setLanguageConfiguration(SPARQL_LANGUAGE_ID, SPARQL_LANGUAGE_CONFIG);
}

export interface SparqlCompletionSpec {
  label: string;
  insertText: string;
  detail: string;
  documentation?: string;
  category:
    | 'keyword'
    | 'function'
    | 'prefix'
    | 'class'
    | 'objectProperty'
    | 'datatypeProperty'
    | 'snippet';
}

/**
 * Pure builder for SPARQL 1.1 completion items using live workspace prefixes,
 * classes, object properties, and datatype properties.
 */
export function buildSparqlCompletions(
  ctx: CompletionContextData,
  typedToken = ''
): SparqlCompletionSpec[] {
  const items: SparqlCompletionSpec[] = [];
  const seen = new Set<string>();
  const filter = typedToken.toLowerCase();

  const pushUnique = (item: SparqlCompletionSpec) => {
    if (seen.has(item.label)) return;
    if (filter && !item.label.toLowerCase().includes(filter)) return;
    seen.add(item.label);
    items.push(item);
  };

  for (const [prefix, ns] of Object.entries(ctx.prefixes || {})) {
    pushUnique({
      label: `${prefix}:`,
      insertText: `${prefix}:`,
      detail: `Prefix → <${ns}>`,
      documentation: `PREFIX ${prefix}: <${ns}>`,
      category: 'prefix',
    });
  }

  for (const cls of ctx.classes || []) {
    pushUnique({
      label: cls.curie,
      insertText: cls.curie,
      detail: `owl:Class — ${cls.label}`,
      documentation: cls.comment || cls.iri,
      category: 'class',
    });
  }

  for (const prop of ctx.objectProperties || []) {
    pushUnique({
      label: prop.curie,
      insertText: prop.curie,
      detail: `owl:ObjectProperty — ${prop.label}`,
      documentation: prop.comment || prop.iri,
      category: 'objectProperty',
    });
  }

  for (const prop of ctx.datatypeProperties || []) {
    pushUnique({
      label: prop.curie,
      insertText: prop.curie,
      detail: `owl:DatatypeProperty — ${prop.label}`,
      documentation: prop.comment || prop.iri,
      category: 'datatypeProperty',
    });
  }

  for (const kw of SPARQL_KEYWORDS) {
    pushUnique({
      label: kw,
      insertText: kw,
      detail: 'SPARQL 1.1 keyword',
      category: 'keyword',
    });
  }

  for (const fn of SPARQL_FUNCTIONS) {
    pushUnique({
      label: `${fn}()`,
      insertText: `${fn}($1)`,
      detail: 'SPARQL 1.1 aggregate / built-in',
      category: 'function',
    });
  }

  pushUnique({
    label: 'SELECT template',
    insertText: 'SELECT ?s ?label\nWHERE {\n  ?s a ${1:kg:Concept} .\n  OPTIONAL { ?s rdfs:label ?label }\n}\nLIMIT 25',
    detail: 'SPARQL SELECT snippet',
    category: 'snippet',
  });

  pushUnique({
    label: 'CONSTRUCT template',
    insertText:
      'CONSTRUCT {\n  ?s a ${1:kg:Concept} ;\n     rdfs:label ?label .\n}\nWHERE {\n  ?s a ${1:kg:Concept} .\n  OPTIONAL { ?s rdfs:label ?label }\n}\nLIMIT 25',
    detail: 'SPARQL CONSTRUCT snippet',
    category: 'snippet',
  });

  return items;
}

export function registerSparqlCompletionProvider(
  monaco: typeof Monaco,
  getContext: () => CompletionContextData
): Monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider(SPARQL_LANGUAGE_ID, {
    triggerCharacters: [':', '?', '$'],
    provideCompletionItems(model, position) {
      const lineContent = model.getLineContent(position.lineNumber);
      const beforeCursor = lineContent.slice(0, position.column - 1);
      const match = /([A-Za-z0-9_.:?-]+)$/.exec(beforeCursor);
      const typedToken = match ? match[1] : '';
      const startColumn = position.column - typedToken.length;

      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn,
        endColumn: position.column,
      };

      const kindMap: Record<SparqlCompletionSpec['category'], Monaco.languages.CompletionItemKind> = {
        prefix: monaco.languages.CompletionItemKind.Module,
        class: monaco.languages.CompletionItemKind.Class,
        objectProperty: monaco.languages.CompletionItemKind.Reference,
        datatypeProperty: monaco.languages.CompletionItemKind.Property,
        keyword: monaco.languages.CompletionItemKind.Keyword,
        function: monaco.languages.CompletionItemKind.Function,
        snippet: monaco.languages.CompletionItemKind.Snippet,
      };

      const specs = buildSparqlCompletions(getContext(), typedToken);
      return {
        suggestions: specs.map((spec) => ({
          label: spec.label,
          kind: kindMap[spec.category],
          detail: spec.detail,
          documentation: spec.documentation,
          insertText: spec.insertText,
          insertTextRules:
            spec.category === 'snippet' || spec.category === 'function'
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
          range,
        })),
      };
    },
  });
}
