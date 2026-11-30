import mysql from 'mysql2/promise'
import { getMariaDbConfig } from './config.js'

function safeErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'UNKNOWN'
}

export function createMariaDbPool(env = process.env, driver = mysql) {
  return driver.createPool(getMariaDbConfig(env))
}

export async function checkMariaDbConnection(pool) {
  let connection
  try {
    connection = await pool.getConnection()
    await connection.query('SELECT 1')
  } catch (error) {
    throw new Error(`MariaDB connection check failed (${safeErrorCode(error)})`)
  } finally {
    connection?.release()
  }
}

export async function closeMariaDbPool(pool) {
  try {
    await pool.end()
  } catch (error) {
    throw new Error(`MariaDB pool shutdown failed (${safeErrorCode(error)})`)
  }
}
