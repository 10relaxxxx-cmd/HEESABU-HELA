const SCALE = 12n
const FACTOR = 10n ** SCALE
const MAX_COEFFICIENT = 10n ** 38n - 1n

function roundedQuotient(numerator, denominator) {
  const quotient = numerator / denominator
  const remainder = numerator % denominator
  if (remainder === 0n || (remainder < 0n ? -remainder : remainder) * 2n < denominator) {
    return quotient
  }
  return quotient + (numerator < 0n ? -1n : 1n)
}

function checked(coefficient) {
  if (coefficient > MAX_COEFFICIENT || coefficient < -MAX_COEFFICIENT) {
    throw new RangeError('Decimal exceeds DECIMAL(38,12) range')
  }
  return coefficient
}

export function decimal(value) {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new TypeError('Decimal value must be a string, number, or bigint')
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('Decimal value must be finite')
  }
  if (typeof value === 'bigint') return checked(value)

  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value).trim())
  if (!match) throw new TypeError('Invalid decimal value')
  const [, sign, whole, fraction = '', exponentText = '0'] = match
  const exponent = Number(exponentText)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new RangeError('Decimal exponent is out of range')
  }
  const digits = BigInt(`${whole}${fraction}` || '0')
  const places = fraction.length - exponent
  let coefficient
  if (places <= Number(SCALE)) {
    coefficient = digits * 10n ** BigInt(Number(SCALE) - places)
  } else {
    coefficient = roundedQuotient(digits, 10n ** BigInt(places - Number(SCALE)))
  }
  if (sign === '-') coefficient = -coefficient
  return checked(coefficient)
}

export function decimalText(value) {
  const coefficient = typeof value === 'bigint' ? checked(value) : decimal(value)
  const negative = coefficient < 0n
  const absolute = negative ? -coefficient : coefficient
  const whole = absolute / FACTOR
  const fraction = String(absolute % FACTOR).padStart(Number(SCALE), '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

export function decimalAdd(left, right) {
  return checked(decimal(left) + decimal(right))
}

export function decimalSubtract(left, right) {
  return checked(decimal(left) - decimal(right))
}

export function decimalMultiply(left, right) {
  const product = decimal(left) * decimal(right)
  const sign = product < 0n ? -1n : 1n
  const absolute = product < 0n ? -product : product
  return checked(sign * roundedQuotient(absolute, FACTOR))
}

export function decimalMultiplyDivide(left, right, divisor) {
  const denominator = decimal(divisor)
  if (denominator === 0n) throw new RangeError('Cannot divide by zero')
  const numerator = decimal(left) * decimal(right)
  const sign = (numerator < 0n) !== (denominator < 0n) ? -1n : 1n
  const absoluteNumerator = numerator < 0n ? -numerator : numerator
  const absoluteDenominator = denominator < 0n ? -denominator : denominator
  return checked(sign * roundedQuotient(absoluteNumerator, absoluteDenominator))
}

export function decimalDivide(left, right) {
  const numerator = decimal(left) * FACTOR
  const denominator = decimal(right)
  if (denominator === 0n) throw new RangeError('Cannot divide by zero')
  const sign = (numerator < 0n) !== (denominator < 0n) ? -1n : 1n
  const absoluteNumerator = numerator < 0n ? -numerator : numerator
  const absoluteDenominator = denominator < 0n ? -denominator : denominator
  return checked(sign * roundedQuotient(absoluteNumerator, absoluteDenominator))
}

export function decimalCompare(left, right) {
  const a = decimal(left)
  const b = decimal(right)
  return a < b ? -1 : a > b ? 1 : 0
}

export function decimalMin(left, right) {
  return decimalCompare(left, right) <= 0 ? decimal(left) : decimal(right)
}

export function decimalMax(left, right) {
  return decimalCompare(left, right) >= 0 ? decimal(left) : decimal(right)
}

export function decimalSum(values) {
  return checked(values.reduce((sum, value) => sum + decimal(value), 0n))
}

export function decimalNumber(value) {
  const coefficient = typeof value === 'bigint' ? checked(value) : decimal(value)
  const number = Number(decimalText(coefficient))
  if (!Number.isFinite(number) || decimal(number) !== coefficient) {
    throw new RangeError('Decimal cannot be represented safely as a JSON number')
  }
  return number
}
