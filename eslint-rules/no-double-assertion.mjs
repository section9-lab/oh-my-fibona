/**
 * Disallow `value as unknown as T` / `value as any as T`.
 *
 * A double assertion is how AI-generated code smuggles a type past the compiler.
 * In this repo, casts are a boundary tool: validate the input, or narrow with a
 * type guard, instead of asserting twice.
 */
const DOUBLE = new Set(['TSUnknownKeyword', 'TSAnyKeyword'])

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow double type assertions (`as unknown as T`).',
      recommended: true,
    },
    schema: [],
    messages: {
      doubleAssertion: 'Avoid `as unknown as X` / `as any as X`. Validate the value or write a type guard instead.',
    },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        const inner = node.expression
        if (inner?.type !== 'TSAsExpression') return
        if (!DOUBLE.has(inner.typeAnnotation?.type)) return
        context.report({ node, messageId: 'doubleAssertion' })
      },
    }
  },
}
