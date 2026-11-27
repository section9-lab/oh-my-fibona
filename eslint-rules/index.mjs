import noDoubleAssertion from './no-double-assertion.mjs'
import noProcessExit from './no-process-exit.mjs'

/** Project rules. Add a file, import it here, and enable it in eslint.config.mjs. */
export default {
  meta: { name: 'fibona' },
  rules: {
    'no-double-assertion': noDoubleAssertion,
    'no-process-exit': noProcessExit,
  },
}
