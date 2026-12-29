function requiredValue(env, key) {
  const value = env[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${key} is required for MariaDB configuration`)
  }
  return value.trim()
}

export function getMariaDbConfig(env = process.env) {
  const host = requiredValue(env, 'MYSQL_HOST')
  const database = requiredValue(env, 'MYSQL_DATABASE')
  if (database.toLowerCase() === 'silverbo_vickadmin') {
    throw new Error('The portfolio database is not an allowed MariaDB target')
  }
  if (database.toLowerCase() === 'silverbo_hesabuhela') {
    throw new Error('The legacy HELATRAK database is not an allowed MariaDB target')
  }
  const user = requiredValue(env, 'MYSQL_USER')
  const password = requiredValue(env, 'MYSQL_PASSWORD')

  const portValue = String(env.MYSQL_PORT ?? '3306').trim()
  if (!/^\d+$/.test(portValue)) {
    throw new Error('MYSQL_PORT must be an integer between 1 and 65535')
  }
  const port = Number(portValue)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('MYSQL_PORT must be an integer between 1 and 65535')
  }
  if (String(env.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
    if (database !== 'silverbo_helatrak' || user !== 'silverbo_helatrak') {
      throw new Error('Production MariaDB configuration must use the approved database and application user')
    }
    if (host !== 'localhost' || port !== 3306) {
      throw new Error('Production MariaDB configuration requires localhost on port 3306')
    }
  }

  const sslValue = String(env.MYSQL_SSL ?? 'false').trim().toLowerCase()
  if (sslValue !== 'true' && sslValue !== 'false') {
    throw new Error('MYSQL_SSL must be "true" or "false"')
  }

  return {
    host,
    port,
    database,
    user,
    password,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    multipleStatements: false,
    timezone: 'Z',
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    decimalNumbers: false,
    ssl: sslValue === 'true' ? { rejectUnauthorized: true } : false,
  }
}
