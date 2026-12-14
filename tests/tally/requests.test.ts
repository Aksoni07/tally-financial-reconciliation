import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCompanyAccountingDatesRequest } from '../../src/tally/requests';

test('company accounting dates request asks Tally for exact company and FY metadata', () => {
  const xml = buildCompanyAccountingDatesRequest('Ashish & Sons');
  assert.ok(xml.includes('<SVCURRENTCOMPANY>Ashish &amp; Sons</SVCURRENTCOMPANY>'));
  assert.ok(xml.includes('<TYPE>Company</TYPE><FETCH>Name, StartingFrom, BooksFrom</FETCH>'));
});
