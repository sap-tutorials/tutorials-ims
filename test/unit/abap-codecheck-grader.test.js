import { describe, expect, it } from 'vitest';
import {
  extractAbapUnitTestSuite,
  isAbapLanguage,
  tryGradeAbapCodeCheck,
} from '../../srv/lib/abap-codecheck-grader.js';

const REFERENCE_WITH_TESTS = `
\`\`\`abap
CLASS lcl_tax DEFINITION.
  PUBLIC SECTION.
    TYPES ty_money TYPE p LENGTH 8 DECIMALS 2.
    CLASS-METHODS gross IMPORTING net TYPE ty_money RETURNING VALUE(rv) TYPE ty_money.
ENDCLASS.
CLASS lcl_tax IMPLEMENTATION.
  METHOD gross.
    rv = net * '1.19'.
  ENDMETHOD.
ENDCLASS.

CLASS ltcl_grader DEFINITION FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.
  PRIVATE SECTION.
    METHODS test_100 FOR TESTING.
    METHODS test_rounding FOR TESTING.
ENDCLASS.

CLASS ltcl_grader IMPLEMENTATION.
  METHOD test_100.
    cl_abap_unit_assert=>assert_equals( act = lcl_tax=>gross( '100.00' ) exp = '119.00' ).
  ENDMETHOD.
  METHOD test_rounding.
    cl_abap_unit_assert=>assert_equals( act = lcl_tax=>gross( '19.95' ) exp = '23.74' ).
  ENDMETHOD.
ENDCLASS.
\`\`\`
`;

describe('Deterministic ABAP Cloud [CODECHECK_N] WASM Grader', () => {
  it('detects abap and abap-cloud languages only', () => {
    expect(isAbapLanguage('abap')).toBe(true);
    expect(isAbapLanguage('abap-cloud')).toBe(true);
    expect(isAbapLanguage('javascript')).toBe(false);
    expect(tryGradeAbapCodeCheck({ submittedCode: 'const x = 1;', language: 'js' })).toBeNull();
  });

  it('extracts only FOR TESTING classes from referenceSolution without colliding with learner class', () => {
    const suite = extractAbapUnitTestSuite(REFERENCE_WITH_TESTS);
    expect(suite).toContain('CLASS ltcl_grader DEFINITION FOR TESTING');
    expect(suite).toContain('CLASS ltcl_grader IMPLEMENTATION');
    expect(suite).not.toContain('CLASS lcl_tax DEFINITION');
  });

  it('fails forbidden classic R/3 statements immediately via ABAP Cloud Gatekeeper with Quick Fix hint', () => {
    const out = tryGradeAbapCodeCheck({
      language: 'abap',
      submittedCode: 'DATA lv_x TYPE i VALUE 5.\nWRITE lv_x.\n',
      referenceSolution: REFERENCE_WITH_TESTS,
      hints: ['Use if_oo_adt_classrun instead of classic list output.'],
    });
    expect(out).not.toBeNull();
    expect(out.modelName).toBe('abap-cloud-wasm');
    expect(out.verdict.verdict).toBe('fail');
    expect(out.verdict.suggestions[0]).toContain('CLOUD_NO_WRITE');
    expect(out.verdict.suggestions[0]).toContain('out->write( lv_x ).');
    expect(out.verdict.hint).toContain('if_oo_adt_classrun');
  });

  it('grades a correct ABAP Cloud submission as pass in < 50 ms with 0 LLM tokens', () => {
    const learner = `
CLASS lcl_tax DEFINITION.
  PUBLIC SECTION.
    TYPES ty_money TYPE p LENGTH 8 DECIMALS 2.
    CLASS-METHODS gross IMPORTING net TYPE ty_money RETURNING VALUE(rv) TYPE ty_money.
ENDCLASS.
CLASS lcl_tax IMPLEMENTATION.
  METHOD gross.
    rv = net * p\`1.19\`.
  ENDMETHOD.
ENDCLASS.
`;
    const out = tryGradeAbapCodeCheck({
      language: 'abap',
      submittedCode: learner,
      referenceSolution: REFERENCE_WITH_TESTS,
    });
    expect(out).not.toBeNull();
    expect(out.verdict.verdict).toBe('pass');
    expect(out.verdict.summary).toContain('2/2');
    expect(out.verdict.suggestions).toEqual([]);
  });

  it('grades a partially passing submission as partial with assertion failure detail', () => {
    const learner = `
CLASS lcl_tax DEFINITION.
  PUBLIC SECTION.
    TYPES ty_money TYPE p LENGTH 8 DECIMALS 2.
    CLASS-METHODS gross IMPORTING net TYPE ty_money RETURNING VALUE(rv) TYPE ty_money.
ENDCLASS.
CLASS lcl_tax IMPLEMENTATION.
  METHOD gross.
    IF net = '100.00'.
      rv = '119.00'.
    ELSE.
      rv = net.
    ENDIF.
  ENDMETHOD.
ENDCLASS.
`;
    const out = tryGradeAbapCodeCheck({
      language: 'abap',
      submittedCode: learner,
      referenceSolution: REFERENCE_WITH_TESTS,
    });
    expect(out).not.toBeNull();
    expect(out.verdict.verdict).toBe('partial');
    expect(out.verdict.summary).toContain('1 of 2');
    expect(out.verdict.suggestions[0]).toContain('test_rounding');
  });

  it('falls through (returns null) when learner ABAP is clean and referenceSolution has no FOR TESTING class', () => {
    const out = tryGradeAbapCodeCheck({
      language: 'abap',
      submittedCode: 'FINAL(lv_ok) = 42.\nout->write( lv_ok ).\n',
      referenceSolution: 'FINAL(lv_ok) = 42.\nout->write( lv_ok ).\n',
    });
    expect(out).toBeNull();
  });
});
