// Testi pomočnikov za videz (js/theme.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moneySplit, categoryColor } from '../js/theme.js';

test('moneySplit: cela števila ločeno od centov in valute', () => {
  const a = moneySplit(382.67);
  assert.equal(a.main, '382');
  assert.match(a.rest, /^,67\s€$/);
  const b = moneySplit(-12345.5);  // sl-SI loči tisočice šele od 10.000 naprej
  assert.match(b.main, /^[−-]12\.345$/);
  assert.match(b.rest, /^,50\s€$/);
  assert.equal(moneySplit(0).main, '0');
});

test('categoryColor: stalna barva, znane kategorije imajo svojo', () => {
  assert.equal(categoryColor('food'), '#ff8a1f');
  assert.equal(categoryColor('moja-kategorija'), categoryColor('moja-kategorija'));
  assert.match(categoryColor('x1'), /^#[0-9a-f]{6}$/);
});
