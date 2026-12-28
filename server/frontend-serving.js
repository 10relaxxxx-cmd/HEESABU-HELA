import express from 'express'
import fs from 'node:fs'
import path from 'node:path'

export function resolveFrontendDirectory({ env = process.env, serverDirectory }) {
  const configuredDirectory = env.FRONTEND_DIST_DIR?.trim()
  if (configuredDirectory) return path.resolve(configuredDirectory)

  if (env.NODE_ENV === 'production') {
    return path.resolve(serverDirectory, '..', '..', 'kinyua.co.ke')
  }
  return path.resolve(serverDirectory, '..', 'dist')
}

export function mountFrontendServing(app, frontendDirectory, { production = false } = {}) {
  const resolvedDirectory = path.resolve(frontendDirectory)
  const indexFile = path.join(resolvedDirectory, 'index.html')
  const hasIndexFile = fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()

  if (production && !hasIndexFile) {
    throw new Error(
      `Production frontend index.html is missing from "${resolvedDirectory}". `
      + 'Set FRONTEND_DIST_DIR to the deployed frontend directory.'
    )
  }
  if (!hasIndexFile) return false

  app.use(express.static(resolvedDirectory))
  app.get(/.*/, (_req, res) => res.sendFile(indexFile))
  return true
}
