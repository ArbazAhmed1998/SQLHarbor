// Run with: node --import ./scripts/ts-resolve.mjs src/shared/filter.test.ts
import assert from 'node:assert/strict'
import { filterWhere } from './filter'

assert.equal(filterWhere([{ field: 'id', condition: '=', value: '5' }]), '`id` = 5')
assert.equal(
  filterWhere([
    { field: 'name', condition: 'LIKE', value: "O'Br%" },
    { field: 'x', condition: 'IS NULL', value: '' },
    { field: '', condition: '=', value: 'ignored' },
    { field: 'y', condition: '=', value: '' }
  ]),
  "`name` LIKE 'O\\'Br%' AND `x` IS NULL"
)
assert.equal(
  filterWhere([
    { field: 'a', condition: 'IN', value: '1, 2,x' },
    { field: 'b', condition: 'BETWEEN', value: '10,20' },
    { field: 'c', condition: 'BETWEEN', value: '10' }
  ]),
  "`a` IN (1, 2, 'x') AND `b` BETWEEN 10 AND 20"
)
assert.equal(filterWhere([]), '')
console.log('filter: all tests passed')
