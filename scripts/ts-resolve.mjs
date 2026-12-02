// Lets `node` run the .ts tests directly: extensionless relative imports resolve to .ts files.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier)) {
      try {
        return next(specifier + '.ts', context)
      } catch {
        // not a .ts file: fall through to normal resolution
      }
    }
    return next(specifier, context)
  }
})
