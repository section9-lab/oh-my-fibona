/**
 * Keep `process.exit()` at the CLI boundary.
 *
 * Library code must throw; only the entry point and the TUI dispose path may
 * end the process. This is the kind of rule that is easier to express as a
 * local ESLint rule than as prose in AGENTS.md.
 */
export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow process.exit() outside the CLI boundary.',
      recommended: true,
    },
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string' },
            description: 'File suffixes (repo-relative) where process.exit is allowed.',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      exit: 'process.exit() is only allowed at the CLI boundary ({{file}}); throw instead.',
    },
  },
  create(context) {
    const options = context.options[0] ?? {}
    const allow = (options.allow ?? []).map((file) => file.replace(/\\/g, '/'))
    const filename = (context.filename ?? '').replace(/\\/g, '/')
    if (allow.some((file) => filename.endsWith(file))) return {}

    return {
      MemberExpression(node) {
        if (node.object?.type !== 'Identifier' || node.object.name !== 'process') return
        if (node.property?.type !== 'Identifier' || node.property.name !== 'exit') return
        context.report({ node, messageId: 'exit', data: { file: filename } })
      },
    }
  },
}
