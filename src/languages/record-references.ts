import { DefaultVisitor } from './default';
import { RECORD_REFERENCES_VERSION } from './record-references-version';
import { lookupJsiiSymbol } from '../jsii/jsii-utils';
import { TargetLanguage } from '../languages/target-language';
import { OTree, NO_SYNTAX } from '../o-tree';
import { AstRenderer } from '../renderer';
import { SubmoduleReference } from '../submodule-reference';
import * as ts from '../typescript/ts';
import { inferredTypeOfExpression, typeOfExpression } from '../typescript/types';
import { Spans } from '../typescript/visible-spans';

// eslint-disable-next-line @typescript-eslint/no-empty-interface
interface RecordReferencesContext {}

type RecordReferencesRenderer = AstRenderer<RecordReferencesContext>;

/**
 * A visitor that collects all types referenced in a particular piece of sample code
 */
export class RecordReferencesVisitor extends DefaultVisitor<RecordReferencesContext> {
  public static readonly VERSION = RECORD_REFERENCES_VERSION;

  public readonly language = TargetLanguage.VISUALIZE;
  public readonly defaultContext = {};
  private readonly references = new Set<string>();

  public constructor(private readonly visibleSpans: Spans) {
    super();
  }

  public fqnsReferenced() {
    return Array.from(this.references).sort();
  }

  public mergeContext(old: RecordReferencesContext, update: Partial<RecordReferencesContext>): RecordReferencesContext {
    return Object.assign({}, old, update);
  }

  /**
   * For a variable declaration, a type counts as "referenced" if it gets assigned a value via an initializer
   *
   * This skips "declare" statements which aren't really interesting.
   */
  public override variableDeclaration(node: ts.VariableDeclaration, renderer: RecordReferencesRenderer): OTree {
    if (this.visibleSpans.containsStartOfNode(node) && node.initializer) {
      const type =
        (node.type && renderer.typeOfType(node.type)) ||
        (node.initializer && typeOfExpression(renderer.typeChecker, node.initializer));

      this.recordSymbol(type.getSymbol(), renderer);
    }

    return super.variableDeclaration(node, renderer);
  }

  public override newExpression(node: ts.NewExpression, context: RecordReferencesRenderer): OTree {
    // Constructor
    if (this.visibleSpans.containsStartOfNode(node)) {
      this.recordNode(node.expression, context);
      if (node.arguments) {
        this.visitArgumentTypes(node.arguments, context);
      }
    }

    return super.newExpression(node, context);
  }

  public override propertyAccessExpression(
    node: ts.PropertyAccessExpression,
    context: RecordReferencesRenderer,
    submoduleReference: SubmoduleReference | undefined,
  ): OTree {
    if (this.visibleSpans.containsStartOfNode(node)) {
      // The property itself
      this.recordNode(node, context);

      // Not currently considering the return type as "referenced"
    }

    return super.propertyAccessExpression(node, context, submoduleReference);
  }

  public override qualifiedName(node: ts.QualifiedName, context: RecordReferencesRenderer): OTree {
    if (this.visibleSpans.containsStartOfNode(node)) {
      this.recordNode(node, context);
    }

    return super.qualifiedName(node, context);
  }

  public override regularCallExpression(node: ts.CallExpression, context: RecordReferencesRenderer): OTree {
    if (this.visibleSpans.containsStartOfNode(node)) {
      // The method itself
      this.recordNode(node.expression, context);

      if (node.arguments) {
        this.visitArgumentTypes(node.arguments, context);
      }

      // Not currently considering the return type as "referenced"
    }

    return super.regularCallExpression(node, context);
  }

  public override objectLiteralExpression(node: ts.ObjectLiteralExpression, context: RecordReferencesRenderer): OTree {
    context.convertAll(node.properties);
    return NO_SYNTAX;
  }

  public override propertyAssignment(node: ts.PropertyAssignment, renderer: RecordReferencesRenderer): OTree {
    const type = typeOfExpression(renderer.typeChecker, node.initializer).getNonNullableType();
    this.recordSymbol(type?.getSymbol(), renderer);
    return super.propertyAssignment(node, renderer);
  }

  public override shorthandPropertyAssignment(
    node: ts.ShorthandPropertyAssignment,
    renderer: RecordReferencesRenderer,
  ): OTree {
    const type = typeOfExpression(renderer.typeChecker, node.name as ts.Identifier).getNonNullableType();
    this.recordSymbol(type?.getSymbol(), renderer);
    return super.shorthandPropertyAssignment(node, renderer);
  }

  /**
   * Visit the arguments by type (instead of by node)
   *
   * This will make sure we recognize the use of a `BucketProps` in a `new Bucket(..., { ... })` call.
   */
  private visitArgumentTypes(args: ts.NodeArray<ts.Expression>, context: RecordReferencesRenderer) {
    for (const argument of args) {
      const type = inferredTypeOfExpression(context.typeChecker, argument);
      this.recordSymbol(type?.getSymbol(), context);
    }
  }

  private recordNode(node: ts.Node, context: RecordReferencesRenderer) {
    this.recordSymbol(context.typeChecker.getSymbolAtLocation(node), context);
  }

  private recordSymbol(symbol: ts.Symbol | undefined, context: RecordReferencesRenderer) {
    if (!symbol) {
      return;
    }
    const jsiiSym = lookupJsiiSymbol(context.typeChecker, symbol);
    if (!jsiiSym) {
      return;
    }

    this.references.add(jsiiSym.fqn);
  }
}
