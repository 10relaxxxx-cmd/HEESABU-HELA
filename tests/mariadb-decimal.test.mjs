import test from 'node:test'
import assert from 'node:assert/strict'
import {
  decimal,
  decimalAdd,
  decimalCompare,
  decimalDivide,
  decimalMax,
  decimalMin,
  decimalMultiply,
  decimalNumber,
  decimalSubtract,
  decimalSum,
  decimalText,
} from '../server/mariadb/decimal.js'

test('decimal arithmetic preserves DECIMAL(38,12) values without binary floating point', () => {
  assert.equal(decimalText(decimalAdd('0.1', '0.2')), '0.3')
  assert.equal(decimalText(decimalMultiply('0.1', '0.2')), '0.02')
  assert.equal(decimalText(decimalDivide('1', '3')), '0.333333333333')
  assert.equal(decimalText(decimalSum(['0.1', '0.2', '0.3'])), '0.6')
})

test('decimal operations round half away from zero at scale 12', () => {
  assert.equal(decimalText(decimal('0.0000000000005')), '0.000000000001')
  assert.equal(decimalText(decimal('-0.0000000000005')), '-0.000000000001')
  assert.equal(decimalText(decimalMultiply('1', '0.0000000000005')), '0.000000000001')
})

test('decimal comparison helpers preserve exact ordering', () => {
  assert.equal(decimalCompare('10000000000000000000.01', '10000000000000000000'), 1)
  assert.equal(decimalText(decimalMin('1.01', '1.001')), '1.001')
  assert.equal(decimalText(decimalMax('1.01', '1.001')), '1.01')
  assert.equal(decimalText(decimalSubtract('1', '0.3')), '0.7')
})

test('decimal values reject unsafe range, invalid values, and lossy JSON number conversion', () => {
  assert.throws(() => decimal('100000000000000000000000000000000000000'), RangeError)
  assert.throws(() => decimal('not-a-number'), TypeError)
  assert.throws(() => decimalNumber('10000000000000000001'), RangeError)
  assert.equal(decimalNumber('0.3'), 0.3)
})
