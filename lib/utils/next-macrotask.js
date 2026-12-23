const { scheduler } = require('timers/promises')

// Resolves in the next macrotask, as timers' setImmediate() does. That one is
// what fake timers replace, for good in a library first loaded while they are
// installed, and every read would then hang: they don't reach this one.
// eslint-disable-next-line n/no-unsupported-features/node-builtins
module.exports = () => scheduler.yield()
