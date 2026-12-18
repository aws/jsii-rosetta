// import { JsiiSymbol, simpleName, namespaceName } from '../jsii/jsii-utils';
// import { jsiiTargetParameter } from '../jsii/packages';
import { AssertionError } from 'node:assert';

import { DefaultVisitor } from './default';
import { TargetLanguage } from './target-language';
import { analyzeObjectLiteral, determineJsiiType, JsiiType, ObjectLiteralStruct } from '../jsii/jsii-types';
import { lookupJsiiSymbolFromNode } from '../jsii/jsii-utils';
import { OTree } from '../o-tree';
import { AstRenderer } from '../renderer';
import { SubmoduleReference } from '../submodule-reference';
import { isExported, isPublic, isPrivate, isReadOnly, isStatic } from '../typescript/ast-utils';
import { analyzeImportDeclaration, ImportStatement } from '../typescript/imports';
import * as ts from '../typescript/ts';
import {
  determineReturnType,
  inferMapElementType,
  inferredTypeOfExpression,
  typeOfExpression,
} from '../typescript/types';

interface GoLanguageContext {
  /**
   * Free floating symbols are made importable across packages by naming with a capital in Go.
   */
  isExported: boolean;

  /**
   * Whether type should be converted a pointer type
   */
  isPtr: boolean;

  /**
   * Whether this is the R-Value in an assignment expression to a pointer value.
   */
  isPtrAssignmentRValue: boolean;

  /**
   * Whether the current element is a parameter delcaration name.
   */
  isParameterName: boolean;

  /**
   * Whether context is within a struct declaration
   */
  isStruct: boolean;

  /**
   * Whether the context is within an interface delcaration.
   */
  isInterface: boolean;

  /**
   * Whether properties are being intialized within a `map` type
   */
  inMapLiteral: boolean;

  /**
   * Wheter to wrap a literal in a pointer constructor ie: jsii.String.
   */
  wrapPtr: boolean;
}

enum DeclarationType {
  STRUCT,
  INTERFACE,
  FUNCTION,
  BUILTIN,
  UNKNOWN,
}

type GoRenderer = AstRenderer<GoLanguageContext>;

interface FormattedId {
  readonly type: DeclarationType;
  readonly formatted: string;
}
export class GoVisitor extends DefaultVisitor<GoLanguageContext> {
  /**
   * Translation version
   *
   * Bump this when you change something in the implementation to invalidate
   * existing cached translations.
   */
  public static readonly VERSION = '3';

  public readonly indentChar = '\t';

  public readonly language = TargetLanguage.GO;

  private readonly idMap = new Map<ts.Symbol | string, FormattedId>();

  public readonly defaultContext: GoLanguageContext = {
    isExported: false,
    isPtr: false,
    isPtrAssignmentRValue: false,
    isStruct: false,
    isInterface: false,
    isParameterName: false,
    inMapLiteral: false,
    wrapPtr: false,
  };

  protected override argumentList(args: readonly ts.Node[] | undefined, renderer: GoRenderer): OTree {
    return new OTree([], args ? renderer.convertAll(args) : [], {
      separator: ', ',
    });
  }

  public override block(node: ts.Block, renderer: GoRenderer): OTree {
    return new OTree(['{'], renderer.convertAll(node.statements), {
      indent: 1,
      suffix: renderer.mirrorNewlineBefore(node.statements[0], '}'),
    });
  }

  public override expressionStatement(node: ts.ExpressionStatement, renderer: GoRenderer): OTree {
    const inner = renderer.convert(node.expression);
    if (inner.isEmpty) {
      return inner;
    }
    return new OTree([inner], [], { canBreakLine: true });
  }

  public override functionDeclaration(node: ts.FunctionDeclaration, renderer: GoRenderer): OTree {
    const funcName = renderer.updateContext({ isExported: isExported(node) }).convert(node.name);
    const returnType = determineReturnType(renderer.typeChecker, node);
    const goType = this.renderType(node.type ?? node, returnType?.getSymbol(), returnType, true, '', renderer);

    const body = node.body?.statements ? renderer.convertAll(node.body.statements) : [];
    return new OTree(
      [
        'func ',
        funcName,
        '(',
        new OTree([], renderer.updateContext({ isPtr: true }).convertAll(node.parameters), {
          separator: ', ',
        }),
        ')',
        goType ? ' ' : '',
        goType,
      ],
      [
        new OTree(
          [' {'],
          [this.defaultArgValues(node.parameters, renderer.updateContext({ wrapPtr: true })), ...body],
          {
            indent: 1,
            suffix: '\n}',
          },
        ),
      ],
      {
        canBreakLine: true,
      },
    );
  }

  public override identifier(
    node: ts.Identifier | ts.StringLiteral | ts.NoSubstitutionTemplateLiteral,
    renderer: GoRenderer,
  ) {
    const symbol = renderer.typeChecker.getSymbolAtLocation(node);

    // If the identifier corresponds to a renamed imported symbol, we need to use the original symbol name, qualified
    // with the import package name, since Go does not allow generalized symbol aliasing (we *could* alias types, but
    // not static functions or constructors).
    const declaration = symbol && (ts.valueDeclarationOf(symbol) ?? ts.declarationsOf(symbol)[0]);
    if (declaration && ts.isImportSpecifier(declaration)) {
      const importInfo = analyzeImportDeclaration(declaration.parent.parent.parent as ts.ImportDeclaration, renderer);
      const packageName =
        importInfo.moduleSymbol?.sourceAssembly?.packageJson.jsii?.targets?.go?.packageName ??
        this.goName(importInfo.packageName, renderer, undefined);

      const importedSymbol = declaration.propertyName
        ? renderer.typeChecker.getSymbolAtLocation(declaration.propertyName)
        : symbol;
      // Note: imported members are (by nature) always exported by the module they are imported from.
      return new OTree([
        packageName,
        '.',
        this.goName(
          (declaration.propertyName ?? declaration.name).text,
          renderer.updateContext({ isExported: true }),
          importedSymbol,
        ),
      ]);
    }

    return new OTree([this.goName(node.text, renderer, symbol)]);
  }

  public override newExpression(node: ts.NewExpression, renderer: GoRenderer): OTree {
    const { classNamespace, className, unexported } = determineClassName.call(this, node.expression);
    return new OTree(
      [
        ...(classNamespace ? [classNamespace, '.'] : []),
        // Constructors of unexported (snippet-local) classes render unexported
        // (see constructorDeclaration) — the call site must match.
        unexported ? 'new' : 'New',
        className,
        '(',
      ],
      renderer.updateContext({ wrapPtr: true }).convertAll(node.arguments ?? []),
      { canBreakLine: true, separator: ', ', suffix: ')' },
    );

    function determineClassName(
      this: GoVisitor,
      expr: ts.Expression,
    ): { classNamespace?: OTree; className: string; unexported?: boolean } {
      if (ts.isIdentifier(expr)) {
        // Imported names are referred to by the original (i.e: exported) name, qualified with the source module's go
        // package name.
        const symbol = renderer.typeChecker.getSymbolAtLocation(expr);
        const declaration = symbol && (ts.valueDeclarationOf(symbol) ?? ts.declarationsOf(symbol)[0]);
        if (declaration && ts.isImportSpecifier(declaration)) {
          const importInfo = analyzeImportDeclaration(
            declaration.parent.parent.parent as ts.ImportDeclaration,
            renderer,
          );
          const packageName =
            importInfo.moduleSymbol?.sourceAssembly?.packageJson.jsii?.targets?.go?.packageName ??
            this.goName(importInfo.packageName, renderer, undefined);

          return {
            classNamespace: new OTree([packageName]),
            className: this.goName(
              (declaration.propertyName ?? declaration.name).text,
              renderer.updateContext({ isExported: true }),
              symbol,
            ),
          };
        }

        // A snippet-local class renders an unexported constructor. Classes
        // that model library types (jsii-resolvable, incl. 'fake-from-jsii'
        // test fixtures) keep the exported naming even when declared
        // unexported in the snippet.
        const classDeclaration = symbol && ts.declarationsOf(symbol).find(ts.isClassDeclaration);
        return {
          className: ucFirst(expr.text),
          unexported:
            classDeclaration != null &&
            !isExported(classDeclaration) &&
            lookupJsiiSymbolFromNode(renderer.typeChecker, expr) == null,
        };
      }
      if (ts.isPropertyAccessExpression(expr)) {
        if (ts.isIdentifier(expr.expression)) {
          return {
            className: ucFirst(expr.name.text),
            classNamespace: renderer.updateContext({ isExported: false }).convert(expr.expression),
          };
        } else if (
          ts.isPropertyAccessExpression(expr.expression) &&
          renderer.submoduleReferences.has(expr.expression)
        ) {
          const submodule = renderer.submoduleReferences.get(expr.expression)!;
          return {
            className: ucFirst(expr.name.text),
            classNamespace: renderer.updateContext({ isExported: false }).convert(submodule.lastNode),
          };
        }
        renderer.reportUnsupported(expr.expression, TargetLanguage.GO);
        return {
          className: ucFirst(expr.name.text),
          classNamespace: new OTree(['#error#']),
        };
      }
      renderer.reportUnsupported(expr, TargetLanguage.GO);
      return { className: expr.getText(expr.getSourceFile()) };
    }
  }

  public override arrayLiteralExpression(
    node: ts.ArrayLiteralExpression,
    renderer: AstRenderer<GoLanguageContext>,
  ): OTree {
    const arrayType =
      inferredTypeOfExpression(renderer.typeChecker, node) ?? renderer.typeChecker.getTypeAtLocation(node);
    const [elementType] = arrayType.isTypeReference() ? renderer.typeChecker.getTypeArguments(arrayType) : [];
    let typeName = elementType
      ? this.renderType(node, elementType.getSymbol(), elementType, true, 'interface{}', renderer)
      : 'interface{}';

    const pointerize = shouldPointerizeArrayLiteral(node, renderer);
    if (pointerize && elementType) {
      const elementJsii = determineJsiiType(renderer.typeChecker, elementType);
      if (elementJsii.kind === 'list') {
        typeName = typeName.replace(/\[\]/g, '*[]');
      }
    }
    const prefix = pointerize ? '&[]' : '[]';

    return new OTree([prefix, typeName, '{'], renderer.convertAll(node.elements), {
      separator: ',',
      trailingSeparator: true,
      suffix: '}',
      indent: 1,
    });
  }

  public override objectLiteralExpression(node: ts.ObjectLiteralExpression, renderer: GoRenderer): OTree {
    const lit = analyzeObjectLiteral(renderer.typeChecker, node);

    switch (lit.kind) {
      case 'unknown':
        return this.unknownTypeObjectLiteralExpression(node, renderer);
      case 'struct':
      case 'local-struct':
        return this.knownStructObjectLiteralExpression(node, lit, renderer);
      case 'map':
        return this.keyValueObjectLiteralExpression(node, renderer);
    }
  }

  public override propertyAssignment(node: ts.PropertyAssignment, renderer: GoRenderer): OTree {
    const key =
      ts.isStringLiteralLikeNode(node.name) || ts.isIdentifier(node.name)
        ? renderer.currentContext.inMapLiteral
          ? JSON.stringify(node.name.text)
          : this.goName(node.name.text, renderer, renderer.typeChecker.getSymbolAtLocation(node.name))
        : renderer.convert(node.name);
    return new OTree(
      [
        key,
        ': ',
        renderer
          .updateContext({
            // Reset isExported, as this was intended for the key name translation...
            isExported: undefined,
            // Struct member values are always pointers...
            isPtr: renderer.currentContext.isStruct,
            wrapPtr: renderer.currentContext.isStruct || renderer.currentContext.inMapLiteral,
          })
          .convert(node.initializer),
      ],
      [],
      {
        canBreakLine: true,
      },
    );
  }

  public override shorthandPropertyAssignment(
    node: ts.ShorthandPropertyAssignment,
    renderer: AstRenderer<GoLanguageContext>,
  ): OTree {
    const key =
      ts.isStringLiteralLikeNode(node.name) || ts.isIdentifier(node.name)
        ? renderer.currentContext.inMapLiteral
          ? JSON.stringify(node.name.text)
          : this.goName(node.name.text, renderer, renderer.typeChecker.getSymbolAtLocation(node.name))
        : renderer.convert(node.name);

    const rawValue = renderer.updateContext({ wrapPtr: true, isStruct: false }).convert(node.name);
    const name = node.name as ts.Identifier;
    const value = isPointerValue(renderer.typeChecker, name)
      ? rawValue
      : wrapPtrExpression(renderer.typeChecker, name, rawValue);

    return new OTree([key, ': ', value], [], { canBreakLine: true });
  }

  public override templateExpression(node: ts.TemplateExpression, renderer: AstRenderer<GoLanguageContext>): OTree {
    let template = '';
    const parameters = new Array<OTree>();

    if (node.head.rawText) {
      template += node.head.rawText;
    }

    for (const span of node.templateSpans) {
      template += '%v';
      parameters.push(renderer.convert(span.expression));
      if (span.literal.rawText) {
        template += span.literal.rawText;
      }
    }

    if (parameters.length === 0) {
      return new OTree([JSON.stringify(template)]);
    }

    return new OTree(
      ['fmt.Sprintf('],
      [
        JSON.stringify(template),
        ...parameters.reduce((list, element) => list.concat(', ', element), new Array<string | OTree>()),
      ],
      {
        canBreakLine: true,
        suffix: ')',
      },
    );
  }

  public override token<A extends ts.TokenSyntaxKind>(node: ts.Token<A>, renderer: GoRenderer): OTree {
    switch (node.kind) {
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.TrueKeyword:
        if (renderer.currentContext.wrapPtr) {
          return new OTree(['jsii.Boolean(', node.getText(), ')']);
        }
        return new OTree([node.getText()]);

      case ts.SyntaxKind.NullKeyword:
      case ts.SyntaxKind.UndefinedKeyword:
        return new OTree(['nil']);
      default:
        return super.token(node, renderer);
    }
  }

  public override unknownTypeObjectLiteralExpression(node: ts.ObjectLiteralExpression, renderer: GoRenderer): OTree {
    return this.keyValueObjectLiteralExpression(node, renderer);
  }

  public override keyValueObjectLiteralExpression(node: ts.ObjectLiteralExpression, renderer: GoRenderer): OTree {
    const valueType = inferMapElementType(node.properties, renderer.typeChecker);

    return new OTree(
      [`map[string]`, this.renderType(node, valueType?.getSymbol(), valueType, true, `interface{}`, renderer), `{`],
      renderer.updateContext({ inMapLiteral: true, wrapPtr: true }).convertAll(node.properties),
      {
        suffix: '}',
        separator: ',',
        trailingSeparator: true,
        indent: 1,
      },
    );
  }

  public override knownStructObjectLiteralExpression(
    node: ts.ObjectLiteralExpression,
    structType: ObjectLiteralStruct,
    renderer: GoRenderer,
  ): OTree {
    const exported = structType.kind === 'struct';
    return new OTree(
      [
        '&',
        this.goName(
          structType.type.getSymbol()!.name,
          renderer.updateContext({ isExported: exported, isPtr: false }),
          structType.type.getSymbol(),
        ),
        '{',
      ],
      renderer.updateContext({ isExported: exported, isStruct: true, inMapLiteral: false }).convertAll(node.properties),
      {
        suffix: '}',
        separator: ',',
        trailingSeparator: true,
        indent: 1,
      },
    );
  }

  public override asExpression(node: ts.AsExpression, renderer: AstRenderer<GoLanguageContext>): OTree {
    const jsiiType = determineJsiiType(renderer.typeChecker, renderer.typeChecker.getTypeFromTypeNode(node.type));
    switch (jsiiType.kind) {
      case 'builtIn':
        switch (jsiiType.builtIn) {
          case 'boolean':
            return new OTree(['bool(', renderer.convert(node.expression), ')'], [], { canBreakLine: true });
          case 'number':
            return new OTree(['f64(', renderer.convert(node.expression), ')'], [], { canBreakLine: true });
          case 'string':
            return new OTree(['string(', renderer.convert(node.expression), ')'], [], { canBreakLine: true });
          case 'any':
          case 'void':
            // Just return the value as-is... Everything is compatible with `interface{}`.
            return renderer.convert(node.expression);
        }
        // To make linter understand there is no fall-through here...
        throw new AssertionError({ message: 'unreachable' });
      case 'list':
      case 'map':
        return renderer.convert(node.expression);
      case 'unknown':
      case 'error':
      case 'namedType':
      case 'intersection':
        return new OTree(
          [renderer.convert(node.expression), '.(', this.renderTypeNode(node.type, false, renderer), ')'],
          [],
          { canBreakLine: true },
        );
      default: {
        const _exhaustive: never = jsiiType;
        throw new AssertionError({ message: String(_exhaustive) });
      }
    }
  }

  public override parameterDeclaration(node: ts.ParameterDeclaration, renderer: GoRenderer): OTree {
    const nodeName = renderer.updateContext({ isParameterName: true, isPtr: false }).convert(node.name);
    const nodeType = node.dotDotDotToken ? (node.type as ts.ArrayTypeNode | undefined)?.elementType : node.type;
    const typeNode = this.renderTypeNode(nodeType, true, renderer);
    return new OTree([...(node.dotDotDotToken ? ['...'] : []), nodeName, ' ', typeNode]);
  }

  public override printStatement(args: ts.NodeArray<ts.Expression>, renderer: GoRenderer): OTree {
    const renderedArgs = this.argumentList(args, renderer);
    return new OTree(['fmt.Println(', renderedArgs, ')']);
  }

  public override propertyAccessExpression(
    node: ts.PropertyAccessExpression,
    renderer: GoRenderer,
    submoduleReference?: SubmoduleReference,
  ): OTree {
    if (submoduleReference != null) {
      return new OTree([
        renderer
          .updateContext({ isExported: false, isPtr: false, wrapPtr: false })
          .convert(submoduleReference.lastNode),
      ]);
    }

    const expressionType = typeOfExpression(renderer.typeChecker, node.expression);
    const valueSymbol = renderer.typeChecker.getSymbolAtLocation(node.name);

    const valueDeclaration = valueSymbol && ts.valueDeclarationOf(valueSymbol);
    const expressionTypeSymbol = expressionType?.getSymbol();
    const expressionValueDeclaration = expressionTypeSymbol && ts.valueDeclarationOf(expressionTypeSymbol);

    const isStaticMember = valueDeclaration != null && isStatic(valueDeclaration);
    const isClassStaticPropertyAccess =
      isStaticMember &&
      expressionValueDeclaration != null &&
      valueDeclaration != null &&
      ts.isClassDeclaration(expressionValueDeclaration) &&
      (ts.isPropertyDeclaration(valueDeclaration) || ts.isAccessorDeclaration(valueDeclaration));
    const isClassStaticMethodAccess =
      isStaticMember &&
      !isClassStaticPropertyAccess &&
      valueDeclaration != null &&
      ts.isMethodDeclaration(valueDeclaration);

    // When the expression has an unknown type (unresolved symbol), has an upper-case first letter,
    // and doesn't end in a call expression (as hinted by the presence of parentheses), we assume
    // it's a type name... In such cases, what comes after can be considered a static member access.
    // Note that the expression might be further qualified, so we check using a regex that checks
    // for the last "." - delimited segment if there's dots in there...
    const expressionLooksLikeTypeReference =
      expressionTypeSymbol == null &&
      /(?:\.|^)[A-Z][^.)]*$/.exec(node.expression.getText(node.expression.getSourceFile())) != null;

    // Whether the node is an enum member reference.
    const isEnumMember = expressionValueDeclaration != null && ts.isEnumDeclaration(expressionValueDeclaration);

    const jsiiSymbol = lookupJsiiSymbolFromNode(renderer.typeChecker, node.name);
    const isExportedTypeName = jsiiSymbol != null && jsiiSymbol.symbolType !== 'module';

    const delimiter =
      isEnumMember || isClassStaticPropertyAccess || isClassStaticMethodAccess || expressionLooksLikeTypeReference
        ? '_'
        : '.';

    return new OTree([
      renderer.convert(node.expression),
      delimiter,
      renderer
        .updateContext({
          isExported:
            isClassStaticPropertyAccess ||
            isClassStaticMethodAccess ||
            expressionLooksLikeTypeReference ||
            isEnumMember ||
            isExportedTypeName,
        })
        .convert(node.name),
      ...(isClassStaticPropertyAccess
        ? ['()']
        : // If the parent's not a call-like expression, and it's an inferred static property access, we need to put call
        // parentheses at the end, as static properties are accessed via synthetic readers.
        expressionLooksLikeTypeReference && findUp(node, ts.isCallLikeExpression) == null
        ? ['()']
        : []),
    ]);
  }

  public override methodSignature(
    node: ts.MethodSignatureDeclaration,
    renderer: AstRenderer<GoLanguageContext>,
  ): OTree {
    const type = this.renderTypeNode(node.type, true, renderer);
    return new OTree(
      [
        renderer.updateContext({ isExported: renderer.currentContext.isExported && isPublic(node) }).convert(node.name),
        '(',
      ],
      renderer.convertAll(node.parameters),
      { suffix: `) ${type}`, canBreakLine: true },
    );
  }

  public override propertyDeclaration(node: ts.PropertyDeclaration, renderer: AstRenderer<GoLanguageContext>): OTree {
    return new OTree(
      [
        renderer
          .updateContext({ isExported: (renderer.currentContext.isExported && isPublic(node)) || isStatic(node) })
          .convert(node.name),
        ' ',
        this.renderTypeNode(node.type, true, renderer),
      ],
      [],
      { canBreakLine: true },
    );
  }

  public override propertySignature(node: ts.PropertySignatureDeclaration, renderer: GoRenderer): OTree {
    if (renderer.currentContext.isInterface) {
      const type = this.renderTypeNode(node.type, true, renderer);
      const getter = new OTree([
        renderer.updateContext({ isExported: renderer.currentContext.isExported && isPublic(node) }).convert(node.name),
        '() ',
        type,
      ]);
      if (isReadOnly(node)) {
        return getter;
      }
      const setter = new OTree([
        '\n',
        renderer.currentContext.isExported && isPublic(node) ? 'Set' : 'set',
        renderer.updateContext({ isExported: true }).convert(node.name),
        '(value ',
        type,
        ')',
      ]);
      return new OTree([getter, setter]);
    }

    return new OTree([
      '\n',
      renderer.updateContext({ isExported: renderer.currentContext.isExported && isPublic(node) }).convert(node.name),
      ' ',
      this.renderTypeNode(node.type, renderer.currentContext.isPtr, renderer),
    ]);
  }

  public override regularCallExpression(node: ts.CallExpression, renderer: GoRenderer): OTree {
    return new OTree([
      renderer.convert(node.expression),
      '(',
      this.argumentList(node.arguments, renderer.updateContext({ wrapPtr: true })),
      ')',
    ]);
  }

  public override returnStatement(node: ts.ReturnStatement, renderer: AstRenderer<GoLanguageContext>): OTree {
    return new OTree(['return ', renderer.updateContext({ wrapPtr: true }).convert(node.expression)], [], {
      canBreakLine: true,
    });
  }

  public override binaryExpression(node: ts.BinaryExpression, renderer: AstRenderer<GoLanguageContext>): OTree {
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const symbol = symbolFor(renderer.typeChecker, node.left);
      // What the right-hand side must be follows from how the left-hand side
      // *renders*, and that differs between the two pointer-valued
      // declarations. A property renders as the pointer field itself
      // (`this.env`), so the RHS has to be a pointer: leave a pointer
      // undereferenced, and wrap a literal — `this.env = "production"` needs
      // `jsii.String("production")`. A parameter renders dereferenced (`*name`,
      // see goName at the bottom of this file), so the target is a value and
      // the RHS has to be one too — exactly the opposite of a property.
      const target = symbol && ts.valueDeclarationOf(symbol);
      const targetRendersAsPointer = target != null && ts.isPropertyDeclaration(target);
      return new OTree([
        renderer.convert(node.left),
        ' = ',
        renderer
          .updateContext({
            isPtrAssignmentRValue: targetRendersAsPointer,
            wrapPtr: targetRendersAsPointer,
          })
          .convert(node.right),
      ]);
    }

    const output = super.binaryExpression(node, renderer.updateContext({ wrapPtr: false, isPtr: false }));
    if (!renderer.currentContext.wrapPtr) {
      return output;
    }
    return wrapPtrExpression(renderer.typeChecker, node, output);
  }

  public override stringLiteral(
    node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral,
    renderer: GoRenderer,
  ): OTree {
    // Go supports backtick-delimited multi-line string literals, similar/same as JavaScript no-substitution templates.
    // We only use this trick if the literal includes actual new line characters (otherwise it just looks weird in go).
    const text =
      ts.isNoSubstitutionTemplateLiteral(node) && /[\n\r]/m.test(node.text)
        ? node.getText(node.getSourceFile())
        : JSON.stringify(node.text);

    return new OTree([`${renderer.currentContext.wrapPtr ? jsiiStr(text) : text}`]);
  }

  public override numericLiteral(node: ts.NumericLiteral, renderer: GoRenderer): OTree {
    const text = `${node.text}`;

    return new OTree([`${renderer.currentContext.wrapPtr ? jsiiNum(text) : text}`]);
  }

  public override classDeclaration(node: ts.ClassDeclaration, renderer: AstRenderer<GoLanguageContext>): OTree {
    const className = node.name
      ? renderer.updateContext({ isExported: isExported(node) }).convert(node.name)
      : 'anonymous';

    const extendsClause = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword);
    const base = extendsClause && this.renderTypeNode(extendsClause.types[0], false, renderer);

    const properties = node.members
      .filter(ts.isPropertyDeclaration)
      .map((prop) => renderer.updateContext({ isStruct: true, isPtr: true }).convert(prop));

    const struct = new OTree(['type ', className, ' struct {'], [...(base ? ['\n', base] : []), ...properties], {
      canBreakLine: true,
      suffix: properties.length > 0 ? renderer.mirrorNewlineBefore(node.members[0], '}') : '\n}',
      indent: 1,
    });

    const methods = [
      node.members.length > 0
        ? // Ensure there is a blank line between thre struct and the first member, but don't put two if there's already
          // one as part of the first member's leading trivia.
          new OTree(['\n\n'], [], { renderOnce: `ws-${node.members[0].getFullStart()}` })
        : '',
      ...renderer.convertAll(
        node.members.filter((member) => !ts.isPropertyDeclaration(member) || (isExported(node) && !isPrivate(member))),
      ),
    ];

    return new OTree([struct], methods, { canBreakLine: true });
  }

  public override structInterfaceDeclaration(node: ts.InterfaceDeclaration, renderer: GoRenderer): OTree {
    const bases =
      node.heritageClauses?.flatMap((hc) => hc.types).map((t) => this.renderTypeNode(t, false, renderer)) ?? [];
    return new OTree(
      ['type ', renderer.updateContext({ isStruct: true }).convert(node.name), ' struct {'],
      [...bases, ...renderer.updateContext({ isStruct: true, isPtr: true }).convertAll(node.members)],
      { indent: 1, canBreakLine: true, separator: '\n', trailingSeparator: true, suffix: '}' },
    );
  }

  public override regularInterfaceDeclaration(
    node: ts.InterfaceDeclaration,
    renderer: AstRenderer<GoLanguageContext>,
  ): OTree {
    if (node.members.length === 0) {
      // Erase empty interfaces as they have no bearing in Go
      return new OTree([]);
    }

    const symbol = renderer.typeChecker.getSymbolAtLocation(node.name);
    const name = this.goName(node.name.text, renderer.updateContext({ isExported: isExported(node) }), symbol);
    return new OTree(
      [`type ${name} interface {`],
      renderer.updateContext({ isInterface: true, isExported: isExported(node) }).convertAll(node.members),
      { indent: 1, canBreakLine: true, separator: '\n', trailingSeparator: true, suffix: '}' },
    );
  }

  public override constructorDeclaration(
    node: ts.ConstructorDeclaration,
    renderer: AstRenderer<GoLanguageContext>,
  ): OTree {
    const parent = node.parent as ts.ClassLikeDeclaration;
    const className = parent.name
      ? this.goName(
          parent.name.text,
          renderer.updateContext({ isExported: isExported(parent) }),
          renderer.typeChecker.getSymbolAtLocation(parent.name),
        )
      : 'anonymous';

    const defaultArgValues = this.defaultArgValues(node.parameters, renderer);

    return new OTree(
      [
        'func ',
        isExported(node.parent) ? 'New' : 'new',
        ucFirst(className),
        '(',
        new OTree([], renderer.convertAll(node.parameters), { separator: ', ' }),
        ') *',
        className,
        ' {',
        new OTree([], [defaultArgValues, '\nthis := &', className, '{}'], {
          indent: 1,
        }),
      ],
      node.body ? renderer.convertAll(node.body.statements) : [],
      { canBreakLine: true, suffix: '\n\treturn this\n}', indent: 1 },
    );
  }

  public override superCallExpression(node: ts.CallExpression, renderer: AstRenderer<GoLanguageContext>): OTree {
    // We're on a `super` call, so we must be extending a base class.
    const classDeclaration = findUp(node, ts.isConstructorDeclaration)!.parent as ts.ClassLikeDeclaration;
    const base = (
      classDeclaration.heritageClauses!.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)!
        .types[0] as ts.ExpressionWithTypeArguments
    ).expression;
    const baseConstructor = ts.isPropertyAccessExpression(base)
      ? new OTree([
          renderer.convert(base.expression),
          '.New',
          ucFirst(this.goName(base.name.text, renderer, renderer.typeChecker.getSymbolAtLocation(base.name))),
        ])
      : ts.isIdentifier(base)
      ? `new${ucFirst(this.goName(base.text, renderer, renderer.typeChecker.getSymbolAtLocation(base)))}`
      : (function () {
          renderer.reportUnsupported(node, TargetLanguage.GO);
          return renderer.convert(base);
        })();

    return new OTree(
      [
        baseConstructor,
        '_Override(this, ',
        this.argumentList(node.arguments, renderer.updateContext({ wrapPtr: true, isPtr: true })),
        ')',
      ],
      [],
      {
        canBreakLine: true,
      },
    );
  }

  public override methodDeclaration(node: ts.MethodDeclaration, renderer: AstRenderer<GoLanguageContext>): OTree {
    if (ts.isObjectLiteralExpression(node.parent)) {
      return super.methodDeclaration(node, renderer);
    }

    const parent = node.parent as ts.ClassLikeDeclaration;
    const className = parent.name
      ? this.goName(
          parent.name.text,
          renderer.updateContext({ isExported: isExported(parent) }),
          renderer.typeChecker.getSymbolAtLocation(parent.name),
        )
      : 'anonymous';

    const returnType = determineReturnType(renderer.typeChecker, node);
    const goReturnType =
      returnType &&
      this.renderType(node.type ?? node, returnType.getSymbol(), returnType, true, 'interface{}', renderer);

    return new OTree(
      [
        'func (this *',
        className,
        ') ',
        renderer.updateContext({ isExported: renderer.currentContext.isExported && isPublic(node) }).convert(node.name),
        '(',
        new OTree([], renderer.convertAll(node.parameters), { separator: ', ' }),
        ') ',
        goReturnType,
        goReturnType ? ' ' : '',
        '{',
      ],
      [
        this.defaultArgValues(node.parameters, renderer),
        ...(node.body ? renderer.convertAll(node.body.statements) : []),
      ],
      { canBreakLine: true, suffix: node.body && node.body.statements.length > 0 ? '\n}' : '}', indent: 1 },
    );
  }

  public override ifStatement(node: ts.IfStatement, renderer: AstRenderer<GoLanguageContext>): OTree {
    const [ifPrefix, ifSuffix, ifIndent] = ts.isBlock(node.thenStatement) ? [' '] : [' {\n', '\n}', 1];
    const ifStmt = new OTree(
      ['if ', renderer.convert(node.expression)],
      [ifPrefix, renderer.convert(node.thenStatement)],
      {
        canBreakLine: true,
        suffix: ifSuffix,
        indent: ifIndent,
      },
    );
    if (!node.elseStatement) {
      return ifStmt;
    }

    const [elsePrefix, elseSuffix, elseIndent] = ts.isBlock(node.elseStatement) ? [' '] : [' {\n', '\n}', 1];
    const elseStmt = new OTree(['else'], [elsePrefix, renderer.convert(node.elseStatement)], {
      canBreakLine: true,
      suffix: elseSuffix,
      indent: elseIndent,
    });

    return new OTree([], [ifStmt, elseStmt], {
      separator: ' ',
      canBreakLine: true,
    });
  }

  public override forOfStatement(node: ts.ForOfStatement, renderer: AstRenderer<GoLanguageContext>): OTree {
    const [prefix, suffix, indent] = ts.isBlock(node.statement) ? [' '] : [' {\n', '\n}', 1];
    return new OTree(
      ['for _, ', nameOf(node.initializer), ' := range ', renderer.convert(node.expression)],
      [prefix, renderer.convert(node.statement)],
      { canBreakLine: true, suffix, indent },
    );

    function nameOf(decl: ts.ForInitializer | ts.Declaration): string | OTree {
      if (ts.isVariableDeclarationList(decl)) {
        if (decl.declarations.length !== 1) {
          renderer.reportUnsupported(decl.declarations[1], TargetLanguage.GO);
        }
        return nameOf(decl.declarations[0]);
      }
      if (ts.isVariableDeclaration(decl)) {
        return decl.name.getText(decl.name.getSourceFile());
      }
      renderer.reportUnsupported(decl, TargetLanguage.GO);
      return renderer.convert(decl);
    }
  }

  public override importStatement(node: ImportStatement, renderer: AstRenderer<GoLanguageContext>): OTree {
    const packageName =
      node.moduleSymbol?.sourceAssembly?.packageJson.jsii?.targets?.go?.packageName ??
      node.packageName
        // Special case namespaced npm package names, so they are mangled the same way pacmak does.
        .replace(/@([a-z0-9_-]+)\/([a-z0-9_-])/, '$1$2')
        .split('/')
        .map((txt) => this.goName(txt, renderer, undefined))
        .filter((txt) => txt !== '')
        .join('/');
    const moduleName = node.moduleSymbol?.sourceAssembly?.packageJson.jsii?.targets?.go?.moduleName
      ? `${node.moduleSymbol.sourceAssembly.packageJson.jsii.targets.go.moduleName}/${packageName}`
      : `github.com/aws-samples/dummy/${packageName}`;

    if (node.imports.import === 'full') {
      // We don't emit the alias if it matches the last path segment (conventionally this is the package name)
      const maybeAlias = node.imports.alias ? `${this.goName(node.imports.alias, renderer, undefined)} ` : '';

      return new OTree([`import ${maybeAlias}${JSON.stringify(moduleName)}`], undefined, { canBreakLine: true });
    }

    if (node.imports.elements.length === 0) {
      // This is a blank import (for side-effects only)
      return new OTree([`import _ ${JSON.stringify(moduleName)}`], undefined, { canBreakLine: true });
    }

    return new OTree([`import ${JSON.stringify(moduleName)}`], undefined, { canBreakLine: true });
  }

  public override variableDeclaration(node: ts.VariableDeclaration, renderer: AstRenderer<GoLanguageContext>): OTree {
    if (!node.initializer) {
      return new OTree([
        'var ',
        renderer.updateContext({ isExported: isExported(node) }).convert(node.name),
        ' ',
        this.renderTypeNode(node.type, false, renderer) || 'interface{}',
      ]);
    }

    return new OTree([
      renderer.updateContext({ isExported: false }).convert(node.name),
      ' := ',
      renderer.convert(node.initializer),
    ]);
  }

  private defaultArgValues(params: ts.NodeArray<ts.ParameterDeclaration>, renderer: GoRenderer) {
    return new OTree(
      params.reduce((accum: OTree[], param) => {
        if (!param.initializer) {
          return accum;
        }

        const name = renderer.updateContext({ isPtr: true }).convert(param.name);
        return [
          ...accum,
          new OTree(
            ['\n', 'if ', name, ' == nil {'],
            ['\n', name, ' = ', renderer.updateContext({ wrapPtr: true }).convert(param.initializer)],
            {
              indent: 1,
              suffix: '\n}',
            },
          ),
        ];
      }, []),
    );
  }

  public mergeContext(old: GoLanguageContext, update: Partial<GoLanguageContext>): GoLanguageContext {
    return Object.assign({}, old, update);
  }

  private renderTypeNode(
    typeNode: ts.TypeNode | ts.HeritageClauseElement | undefined,
    isPtr: boolean,
    renderer: GoRenderer,
  ): string {
    if (!typeNode) {
      return '';
    }
    return this.renderType(
      typeNode,
      renderer.typeChecker.getTypeFromTypeNode(typeNode as ts.TypeNode).getSymbol(),
      renderer.typeOfType(typeNode as ts.TypeNode),
      isPtr,
      renderer.textOf(typeNode),
      renderer,
    );
  }

  private renderType(
    typeNode: ts.Node,
    typeSymbol: ts.Symbol | undefined,
    type: ts.Type | undefined,
    isPtr: boolean,
    fallback: string,
    renderer: GoRenderer,
  ): string {
    if (type === undefined) {
      return fallback;
    }

    const jsiiType = determineJsiiType(renderer.typeChecker, type);

    const doRender = (jType: JsiiType, asPtr: boolean, typeSym: ts.Symbol | undefined): string => {
      const prefix = asPtr ? '*' : '';
      switch (jType.kind) {
        case 'unknown':
          return fallback;
        case 'error':
          renderer.report(typeNode, jType.message);
          return fallback;
        case 'map':
          return `map[string]${doRender(jType.elementType, true, jType.elementTypeSymbol)}`;
        case 'list':
          return `[]${doRender(jType.elementType, true, jType.elementTypeSymbol)}`;
        case 'namedType':
          return this.goName(jType.name, renderer, typeSym);
        case 'intersection':
          const renderedBranches = jType.branches.map((t, i) => doRender(t, false, jType.branchSymbols[i]));
          return `interface { ${renderedBranches.join('; ')} }`;
        case 'builtIn':
          switch (jType.builtIn) {
            case 'boolean':
              return `${prefix}bool`;
            case 'number':
              return `${prefix}f64`;
            case 'string':
              return `${prefix}string`;
            case 'any':
              return 'interface{}';
            case 'void':
              return '';
          }
      }
    };

    return doRender(jsiiType, isPtr, typeSymbol);
  }

  /**
   * Guess an item's go name based on it's TS name and context
   */
  private goName(input: string, renderer: GoRenderer, symbol: ts.Symbol | undefined) {
    let text = input.replace(/[^a-z0-9_]/gi, '');

    // Symbols can be an index signature, if this is a dot-style access to a map member. In this
    // case we should not cache against the symbol as this would cause all such accesses to the same
    // object to return the same text, which would be incorrect!
    const indexSignature = ts.SymbolFlags.Signature | ts.SymbolFlags.Transient;
    const cacheKey = symbol != null && (symbol.flags & indexSignature) === indexSignature ? input : symbol ?? input;

    const prev = this.idMap.get(cacheKey) ?? this.idMap.get(input);

    const firstDeclaration = symbol && ts.declarationsOf(symbol)[0];
    const symbolExported =
      firstDeclaration && ts.getCombinedModifierFlags(firstDeclaration as ts.Declaration) & ts.ModifierFlags.Export;

    // For some reason we are considering a global flag here; that solves cases
    // where the type is being declared, but it doesn't solve cases where the
    // type is being referenced. Also consider a potential `export` keyword on
    // the type declaration.
    const isExp = renderer.currentContext.isExported || symbolExported;

    if (prev) {
      // If an identifier has been renamed go get it
      text = prev.formatted;
    } else if (isExp && !renderer.currentContext.inMapLiteral) {
      // Uppercase exported and public symbols/members
      text = ucFirst(text);
    } else if (!renderer.currentContext.inMapLiteral) {
      // Lowercase unexported items that are capitalized in TS like structs/interfaces/classes
      text = lcFirst(text);
    }

    text = prefixReserved(text);

    if (text !== input && prev == null) {
      this.idMap.set(cacheKey, { formatted: text, type: getDeclarationType(renderer.currentContext) });
    }

    if (
      // Non-pointer references to parameters need to be de-referenced
      (!renderer.currentContext.isPtr &&
        !renderer.currentContext.isParameterName &&
        symbol?.valueDeclaration?.kind === ts.SyntaxKind.Parameter &&
        !renderer.currentContext.isPtrAssignmentRValue) ||
      // Pointer reference to non-interfaces are prefixed with *
      (renderer.currentContext.isPtr && prev && prev?.type !== DeclarationType.INTERFACE)
    ) {
      return `*${text}`;
    }
    return text;
  }
}

/**
 * Uppercase the first letter
 */
function ucFirst(x: string) {
  return x.substring(0, 1).toUpperCase() + x.substring(1);
}

/**
 * Lowercase the first letter
 */
function lcFirst(x: string) {
  return x.substring(0, 1).toLowerCase() + x.substring(1);
}

/** True when this slice is assigned to a jsii struct collection field (`*[]*T`). */
function shouldPointerizeArrayLiteral(node: ts.ArrayLiteralExpression, renderer: GoRenderer): boolean {
  if (!renderer.currentContext.isPtr || renderer.currentContext.inMapLiteral) {
    return false;
  }
  const assignment = enclosingPropertyAssignment(node);
  if (!assignment || !ts.isObjectLiteralExpression(assignment.parent)) {
    return false;
  }
  return analyzeObjectLiteral(renderer.typeChecker, assignment.parent).kind === 'struct';
}

function enclosingPropertyAssignment(node: ts.Node): ts.PropertyAssignment | undefined {
  let current: ts.Node = node;
  for (;;) {
    const parent = current.parent;
    if (!parent) {
      return undefined;
    }
    if (wrapperOperand(parent) === current) {
      current = parent;
      continue;
    }
    if (ts.isArrayLiteralExpression(parent)) {
      current = parent;
      continue;
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === current) {
      return parent;
    }
    return undefined;
  }
}

function wrapperOperand(node: ts.Node): ts.Expression | undefined {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertion(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return node.expression;
  }
  return undefined;
}

function wrapPtrExpression(typeChecker: ts.Checker, node: ts.Expression, unwrapped: OTree): OTree {
  const type = typeOfExpression(typeChecker, node);
  const jsiiType = determineJsiiType(typeChecker, type);
  if (jsiiType.kind !== 'builtIn') {
    return unwrapped;
  }
  switch (jsiiType.builtIn) {
    case 'boolean':
      return new OTree(['jsii.Boolean(', unwrapped, ')']);
    case 'number':
      return new OTree(['jsii.Number(', unwrapped, ')']);
    case 'string':
      return new OTree(['jsii.String(', unwrapped, ')']);
    case 'any':
    case 'void':
      return unwrapped;
  }
}

/**
 * Wrap a string literal in the jsii.String helper
 */
function jsiiStr(x: string) {
  return `jsii.String(${x})`;
}

/**
 * Wrap a string literal in the jsii.String helper
 */
function jsiiNum(x: string) {
  return `jsii.Number(${x})`;
}

/**
 * Prefix reserved word identifiers with _
 */
function prefixReserved(x: string) {
  if (['struct'].includes(x)) {
    return `${x}_`;
  }
  return x;
}

function getDeclarationType(ctx: GoLanguageContext) {
  if (ctx.isStruct) {
    return DeclarationType.STRUCT;
  }

  return DeclarationType.UNKNOWN;
}

function findUp<T extends ts.Node>(node: ts.Node, predicate: (node: ts.Node) => node is T): T | undefined {
  if (predicate(node)) {
    return node;
  }
  if (node.parent == null) {
    return undefined;
  }
  return findUp(node.parent, predicate);
}

function symbolFor(typeChecker: ts.Checker, node: ts.Node): ts.Symbol | undefined {
  if (ts.isIdentifier(node)) {
    return typeChecker.getSymbolAtLocation(node);
  }
  if (ts.isPropertyAccessExpression(node)) {
    return typeChecker.getSymbolAtLocation(node.name);
  }
  // I don't know 🤷🏻‍♂️
  return undefined;
}

/**
 * Checks whether the provided node corresponds to a pointer-value.
 *
 * NOTE: This currently only checkes for parameter declarations. This is
 * presently used only to determine whether a variable reference needs to be
 * wrapped or not (i.e: "jsii.String(varStr)"), and parameter references are the
 * only "always pointer" values possible in that particular context.
 *
 * @param typeChecker a TypeChecker to use to resolve the node's symbol.
 * @param node        the node to be checked.
 *
 * @returns true if the node corresponds to a pointer-value.
 */
function isPointerValue(typeChecker: ts.Checker, node: ts.Node): boolean {
  const symbol = typeChecker.getSymbolAtLocation(node);
  if (symbol == null) {
    // Can't find symbol, assuming it's a pointer...
    return true;
  }

  const declaration = symbol.valueDeclaration;
  if (declaration == null) {
    // Doesn't have declaration, assuming it's a pointer...
    return true;
  }

  // Now check if this is known pointer kind or not....
  return ts.isParameterDeclaration(node);
}
