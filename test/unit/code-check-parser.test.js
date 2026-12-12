import { describe, it, expect } from 'vitest';
import { parseCodeCheckBlocks, attachCodeCheckSpecs } from '../../scripts/parsers/codecheck.js';

describe('parseCodeCheckBlocks', () => {
  it('extracts a complete block with all sections', () => {
    const input = `[CODECHECK_3]
###Language
javascript

###Goal
The handler should add a before READ event on Books.

###Hints
- See srv/cat-service.js
- Use cds.ql

###ReferenceSolution
this.before('READ', 'Books', req => req.query.where('stock >', 0));
`;
    const out = parseCodeCheckBlocks(input);
    expect(out.size).toBe(1);
    const spec = out.get(3);
    expect(spec.goal).toMatch(/before READ event on Books/);
    expect(spec.language).toBe('javascript');
    expect(spec.hints).toEqual(['See srv/cat-service.js', 'Use cds.ql']);
    expect(spec.referenceSolution).toMatch(/req\.query\.where/);
  });

  it('omits optional sections when absent', () => {
    const input = `[CODECHECK_1]
###Goal
Make it work.
`;
    const spec = parseCodeCheckBlocks(input).get(1);
    expect(spec.goal).toBe('Make it work.');
    expect(spec.language).toBeUndefined();
    expect(spec.hints).toBeUndefined();
    expect(spec.referenceSolution).toBeUndefined();
  });

  it('returns empty when goal is missing', () => {
    const input = `[CODECHECK_1]
###Language
javascript
`;
    expect(parseCodeCheckBlocks(input).size).toBe(0);
  });

  it('parses multiple blocks for different steps', () => {
    const input = `[CODECHECK_1]
###Goal
First.
[CODECHECK_5]
###Goal
Fifth.
`;
    const out = parseCodeCheckBlocks(input);
    expect(out.get(1).goal).toBe('First.');
    expect(out.get(5).goal).toBe('Fifth.');
  });

  it('coexists with [VALIDATE_N] blocks', () => {
    const input = `[VALIDATE_2]
###Rule
multiple-choice
###Question
Which is true?
###Match
[x] A
[ ] B
[CODECHECK_3]
###Goal
Implement the handler.
`;
    const out = parseCodeCheckBlocks(input);
    expect(out.size).toBe(1);
    expect(out.get(3).goal).toBe('Implement the handler.');
  });

  it('CODECHECK block is closed by a subsequent [VALIDATE_N] marker', () => {
    const input = `[CODECHECK_1]
###Goal
Implement the handler.
[VALIDATE_2]
###Rule
multiple-choice
###Question
Which is true?
###Match
[x] A
[ ] B`;
    const out = parseCodeCheckBlocks(input);
    expect(out.size).toBe(1);
    expect(out.get(1).goal).toBe('Implement the handler.');
  });

  it('strips bullet markers from hints', () => {
    const input = `[CODECHECK_1]
###Goal
G.
###Hints
- one
- two
* three
`;
    expect(parseCodeCheckBlocks(input).get(1).hints).toEqual(['one', 'two', 'three']);
  });

  it('parses optional ###Files section with required/optional flags, sets allowFileUpload: true, and rejects unsafe paths (#3367 Phase 2)', () => {
    const input = `[CODECHECK_4]
###Goal
Create the schema and service projection.
###Files
- db/schema.cds
- srv/cat-service.cds (required)
- srv/cat-service.js (optional)
- package.json?
- ../secret.txt
- /etc/passwd
`;
    const spec = parseCodeCheckBlocks(input).get(4);
    expect(spec.allowFileUpload).toBe(true);
    expect(spec.files).toEqual([
      { path: 'db/schema.cds', required: true },
      { path: 'srv/cat-service.cds', required: true },
      { path: 'srv/cat-service.js', required: false },
      { path: 'package.json', required: false },
    ]);
  });

  it('defaults allowFileUpload to undefined (off) unless ###AllowFileUpload: true or ###Files is authored (#3367)', () => {
    const plain = parseCodeCheckBlocks(`[CODECHECK_1]\n###Goal\nPaste only.\n`).get(1);
    expect(plain.allowFileUpload).toBeUndefined();

    const optedIn = parseCodeCheckBlocks(
      `[CODECHECK_2]\n###Goal\nUpload a file.\n###AllowFileUpload\ntrue\n`
    ).get(2);
    expect(optedIn.allowFileUpload).toBe(true);
  });

  it('closes [CODECHECK_N] before sibling [ASSERT_N] / [GRADING_CONTEXT] / [AUTOAUTHOR_*] markers and keeps hasReference=true for @stored-in-ims (#3421)', () => {
    const input = `[CODECHECK_4]
###Goal
Write entity Books.

###Language
cds

###ReferenceSolution
@stored-in-ims

[ASSERT_4]
###Type
file
###Path
db/schema.cds
###Expect
exists
`;
    const specs = parseCodeCheckBlocks(input);
    expect(specs.size).toBe(1);
    const spec = specs.get(4);
    expect(spec.referenceSolution).toBe('@stored-in-ims');

    const steps = [{ number: 4 }];
    const sidecar = attachCodeCheckSpecs(steps, specs);
    expect(steps[0].codeCheck.hasReference).toBe(true);
    expect(steps[0].codeCheck.referenceSolution).toBeUndefined();
    expect(sidecar[0].referenceSolution).toBe('@stored-in-ims');
  });
});
