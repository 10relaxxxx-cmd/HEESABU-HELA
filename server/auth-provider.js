export const AUTH_PROVIDER = process.env.AUTH_PROVIDER ?? 'sqlite'

if (AUTH_PROVIDER !== 'sqlite') {
  throw new Error('Unsupported AUTH_PROVIDER. Only "sqlite" is supported.')
}
