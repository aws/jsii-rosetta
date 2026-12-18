import { hasAnyFlag, analyzeStructType, JsiiSymbol } from './jsii-utils';
import * as ts from '../typescript/ts';

import { inferredTypeOfExpression, BuiltInType, builtInTypeName, mapElementType } from '../typescript/types';

// eslint-disable-next-line prettier/prettier
export type JsiiType =
  | { kind: 'unknown' }
  | { kind: 'error'; message: string }
  | { kind: 'map' | 'list'; elementType: JsiiType; elementTypeSymbol: ts.Symbol | undefined }
  | { kind: 'namedType'; name: string }
  | { kind: 'builtIn'; builtIn: BuiltInType }
  | { kind: 'intersection'; branches: JsiiType[]; branchSymbols: (ts.Symbol | undefined)[] };

export function determineJsiiType(typeChecker: ts.TypeChecker, type: ts.Type): JsiiType {
  // this means the snippet didn't have enough info for the TypeScript compiler to figure out the type -
  // so, just render the fallback
  if (type.isErrorType()) {
    return { kind: 'unknown' };
  }

  // The non-nullable version of `void` is `never`, so check first...
  if ((type.flags & (ts.TypeFlags.Void | ts.TypeFlags.VoidLike)) !== 0) {
    return { kind: 'builtIn', builtIn: 'void' };
  }
  // The non-nullable version of `unknown` is some ObjectType, so check first...
  if ((type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) !== 0) {
    return { kind: 'builtIn', builtIn: 'any' };
  }

  type = type.getNonNullableType();

  const mapValuesType = mapElementType(type, typeChecker);
  if (mapValuesType.result === 'map') {
    return {
      kind: 'map',
      elementType: mapValuesType.elementType
        ? determineJsiiType(typeChecker, mapValuesType.elementType)
        : { kind: 'builtIn', builtIn: 'any' },
      elementTypeSymbol: mapValuesType.elementType?.getSymbol(),
    };
  }

  const typeSymbol = type.getSymbol();
  if (typeSymbol?.name === 'Array') {
    const typeArguments = type.isTypeReference() ? typeChecker.getTypeArguments(type) : [];

    if (typeArguments.length === 1) {
      return {
        kind: 'list',
        elementType: determineJsiiType(typeChecker, typeArguments[0]),
        elementTypeSymbol: typeArguments[0].getSymbol(),
      };
    }

    return {
      kind: 'list',
      elementType: { kind: 'builtIn', builtIn: 'any' },
      elementTypeSymbol: undefined,
    };
  }

  // User-defined or aliased type
  const aliasSymbol = type.getAliasSymbol();
  if (aliasSymbol) {
    return { kind: 'namedType', name: aliasSymbol.name };
  }
  if (typeSymbol) {
    return { kind: 'namedType', name: typeSymbol.name };
  }

  const typeScriptBuiltInType = builtInTypeName(type);
  if (typeScriptBuiltInType) {
    return { kind: 'builtIn', builtIn: typeScriptBuiltInType };
  }

  if (type.isIntersectionType()) {
    const branches = type.getTypes();
    return {
      kind: 'intersection',
      branches: branches.map((t) => determineJsiiType(typeChecker, t)),
      branchSymbols: branches.map((t) => t.getSymbol()),
    };
  }

  if (type.isUnionType()) {
    return {
      kind: 'error',
      message: `Type unions are not supported in examples, got: ${typeChecker.typeToString(type)}`,
    };
  }

  return { kind: 'unknown' };
}

export type ObjectLiteralAnalysis = ObjectLiteralStruct | { readonly kind: 'map' } | { readonly kind: 'unknown' };

export type ObjectLiteralStruct =
  | { readonly kind: 'struct'; readonly type: ts.Type; readonly jsiiSym: JsiiSymbol }
  | { readonly kind: 'local-struct'; readonly type: ts.Type };

export function analyzeObjectLiteral(
  typeChecker: ts.TypeChecker,
  node: ts.ObjectLiteralExpression,
): ObjectLiteralAnalysis {
  const type = inferredTypeOfExpression(typeChecker, node);
  if (!type) {
    return { kind: 'unknown' };
  }

  const call = findEnclosingCallExpression(node);
  const isDeclaredCall = !!(call && typeChecker.getResolvedSignature(call)?.declaration);

  if (hasAnyFlag(type.flags, ts.TypeFlags.Any)) {
    // The type checker by itself won't tell us the difference between an `any` that
    // was literally declared as a type in the code, vs an `any` it assumes because it
    // can't find a function's type declaration.
    //
    // Search for the function's declaration and only if we can't find it,
    // the type is actually unknown (otherwise it's a literal 'any').
    return isDeclaredCall ? { kind: 'map' } : { kind: 'unknown' };
  }

  // If the type is a union between a struct and something else, return the first possible struct
  const structCandidates = type.isUnionType() ? type.getTypes() : [type];
  for (const candidate of structCandidates) {
    const structType = analyzeStructType(typeChecker, candidate);
    if (structType) {
      return structType;
    }
  }

  return { kind: 'map' };
}

function findEnclosingCallExpression(node?: ts.Node): ts.CallLikeExpression | undefined {
  while (node) {
    if (ts.isCallLikeExpression(node)) {
      return node;
    }
    node = node.parent;
  }

  return undefined;
}
