import * as ts from '../lib/typescript/ts';
import { annotateStrictDiagnostic, hasStrictBranding } from '../lib/util';

describe(annotateStrictDiagnostic, () => {
  let diagnostic: ts.Diagnostic;

  beforeEach(() => {
    diagnostic = {
      category: ts.DiagnosticCategory.Error,
      code: 999,
      text: 'messageText',
      pos: 0,
      end: 0,
    };
  });

  test('adds strict property', () => {
    annotateStrictDiagnostic(diagnostic);

    expect(hasStrictBranding(diagnostic)).toEqual(true);
  });

  test('do not add strict property', () => {
    expect(hasStrictBranding(diagnostic)).toEqual(false);
  });
});
