import type * as Monaco from 'monaco-editor';

export const TURTLE_LANGUAGE_ID = 'turtle';
export const HORIZON_LIGHT_THEME = 'horizon-turtle-light';
export const HORIZON_DARK_THEME = 'horizon-turtle-dark';

let registered = false;

export const TURTLE_MONARCH_TOKENS: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.ttl',
  ignoreCase: false,

  keywords: ['a', 'true', 'false'],

  tokenizer: {
    root: [
      // Comments
      [/#.*$/, 'comment'],

      // Directives (@prefix, @base, PREFIX, BASE)
      [/@(?:prefix|base)\b/, 'keyword.directive'],
      [/\b(?:PREFIX|BASE)\b/i, 'keyword.directive'],

      // Full IRIs <https://...>
      [/<[^<>"{}|^`\\\s]*>/, 'string.iri'],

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

      // Prefixed names (CURIEs) — distinguish prefix vs local name
      [/([A-Za-z][A-Za-z0-9._-]*)?:([A-Za-z0-9_][A-Za-z0-9._-]*)?/, 'type.curie'],

      // Numeric literals
      [/[+-]?\d+\.\d+(?:[eE][+-]?\d+)?/, 'number.float'],
      [/[+-]?\d+(?:[eE][+-]?\d+)?/, 'number'],

      // Boolean & `a` predicate keyword
      [/\b(?:a|true|false)\b/, 'keyword'],

      // Brackets & collections
      [/[[\]()]/, '@brackets'],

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

export const TURTLE_LANGUAGE_CONFIG: Monaco.languages.LanguageConfiguration = {
  comments: {
    lineComment: '#',
  },
  brackets: [
    ['[', ']'],
    ['(', ')'],
    ['<', '>'],
  ],
  autoClosingPairs: [
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '<', close: '>' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
  surroundingPairs: [
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '<', close: '>' },
    { open: '"', close: '"' },
  ],
};

export function registerTurtleLanguage(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;

  monaco.languages.register({
    id: TURTLE_LANGUAGE_ID,
    extensions: ['.ttl', '.turtle', '.n3'],
    aliases: ['Turtle', 'turtle', 'TTL'],
    mimetypes: ['text/turtle'],
  });

  monaco.languages.setMonarchTokensProvider(TURTLE_LANGUAGE_ID, TURTLE_MONARCH_TOKENS);
  monaco.languages.setLanguageConfiguration(TURTLE_LANGUAGE_ID, TURTLE_LANGUAGE_CONFIG);

  monaco.editor.defineTheme(HORIZON_LIGHT_THEME, {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment.ttl', foreground: '6A6D70', fontStyle: 'italic' },
      { token: 'keyword.directive.ttl', foreground: '0064D9', fontStyle: 'bold' },
      { token: 'keyword.ttl', foreground: 'A100C2', fontStyle: 'bold' },
      { token: 'string.iri.ttl', foreground: '07838F' },
      { token: 'type.curie.ttl', foreground: '0057D2' },
      { token: 'string.ttl', foreground: '256F3A' },
      { token: 'string.quote.ttl', foreground: '256F3A' },
      { token: 'attribute.lang.ttl', foreground: 'C35500' },
      { token: 'variable.blank.ttl', foreground: '8D2A0B' },
      { token: 'number.ttl', foreground: 'B05000' },
      { token: 'number.float.ttl', foreground: 'B05000' },
      { token: 'delimiter.ttl', foreground: '556B82' },
      // SPARQL 1.1 Horizon Light rules (shared global Monaco theme)
      { token: 'comment.sparql', foreground: '6A6D70', fontStyle: 'italic' },
      { token: 'keyword.sparql', foreground: '0064D9', fontStyle: 'bold' },
      { token: 'keyword.builtin.sparql', foreground: 'A100C2', fontStyle: 'bold' },
      { token: 'variable.sparql', foreground: 'C35500', fontStyle: 'bold' },
      { token: 'variable.blank.sparql', foreground: '8D2A0B' },
      { token: 'string.iri.sparql', foreground: '07838F' },
      { token: 'type.curie.sparql', foreground: '0057D2' },
      { token: 'string.sparql', foreground: '256F3A' },
      { token: 'string.quote.sparql', foreground: '256F3A' },
      { token: 'attribute.lang.sparql', foreground: 'C35500' },
      { token: 'number.sparql', foreground: 'B05000' },
      { token: 'number.float.sparql', foreground: 'B05000' },
      { token: 'operator.sparql', foreground: '556B82' },
      { token: 'delimiter.sparql', foreground: '556B82' },
    ],
    colors: {
      'editor.background': '#FFFFFF',
      'editorLineNumber.foreground': '#8396A8',
      'editor.lineHighlightBackground': '#F5F6F7',
    },
  });

  monaco.editor.defineTheme(HORIZON_DARK_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment.ttl', foreground: '8396A8', fontStyle: 'italic' },
      { token: 'keyword.directive.ttl', foreground: '4DB1FF', fontStyle: 'bold' },
      { token: 'keyword.ttl', foreground: 'DF8BFF', fontStyle: 'bold' },
      { token: 'string.iri.ttl', foreground: '4FD2E3' },
      { token: 'type.curie.ttl', foreground: '79C0FF' },
      { token: 'string.ttl', foreground: '7BE28C' },
      { token: 'string.quote.ttl', foreground: '7BE28C' },
      { token: 'attribute.lang.ttl', foreground: 'F8A96B' },
      { token: 'variable.blank.ttl', foreground: 'F58B00' },
      { token: 'number.ttl', foreground: 'FFB366' },
      { token: 'number.float.ttl', foreground: 'FFB366' },
      { token: 'delimiter.ttl', foreground: 'A9B4BE' },
      // SPARQL 1.1 Horizon Dark rules (shared global Monaco theme)
      { token: 'comment.sparql', foreground: '8396A8', fontStyle: 'italic' },
      { token: 'keyword.sparql', foreground: '4DB1FF', fontStyle: 'bold' },
      { token: 'keyword.builtin.sparql', foreground: 'DF8BFF', fontStyle: 'bold' },
      { token: 'variable.sparql', foreground: 'F8A96B', fontStyle: 'bold' },
      { token: 'variable.blank.sparql', foreground: 'F58B00' },
      { token: 'string.iri.sparql', foreground: '4FD2E3' },
      { token: 'type.curie.sparql', foreground: '79C0FF' },
      { token: 'string.sparql', foreground: '7BE28C' },
      { token: 'string.quote.sparql', foreground: '7BE28C' },
      { token: 'attribute.lang.sparql', foreground: 'F8A96B' },
      { token: 'number.sparql', foreground: 'FFB366' },
      { token: 'number.float.sparql', foreground: 'FFB366' },
      { token: 'operator.sparql', foreground: 'A9B4BE' },
      { token: 'delimiter.sparql', foreground: 'A9B4BE' },
    ],
    colors: {
      'editor.background': '#1D232A',
      'editorLineNumber.foreground': '#6F7D8B',
      'editor.lineHighlightBackground': '#242C35',
    },
  });
}

/**
 * Find the 1-based line number where a subject block (`curie` or `<iri>`) starts
 * in the Turtle source so clicking a class/property jumps straight to its block.
 */
export function findSubjectLine(turtleSource: string, curie: string, iri?: string): number {
  if (!turtleSource) return 1;
  const lines = turtleSource.replace(/\r\n/g, '\n').split('\n');
  const fullTarget = iri ? `<${iri}>` : null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || /^\s/.test(line) || line.startsWith('#')) continue;
    const firstToken = line.trim().split(/\s+/)[0];
    if (firstToken === curie || (fullTarget && firstToken === fullTarget)) {
      return i + 1;
    }
  }
  return 1;
}
