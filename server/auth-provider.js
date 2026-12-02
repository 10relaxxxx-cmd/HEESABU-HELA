export const AUTH_PROVIDER = process.env.AUTH_PROVIDER ?? 'express'

if (AUTH_PROVIDER !== 'express') {
  throw new Error('Unsupported AUTH_PROVIDER. Only "express" is supported.')
}
