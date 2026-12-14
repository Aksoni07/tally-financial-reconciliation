import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRawReport } from '../../src/tally/client';

// ── Helpers ───────────────────────────────────────────────────────────────────

function mockOk(body: string): typeof fetch {
  return async () => new Response(body, { status: 200 });
}

function mockStatus(status: number): typeof fetch {
  return async () => new Response('Error', { status });
}

function mockNetworkError(message: string): typeof fetch {
  return async () => {
    throw new Error(message);
  };
}

function mockAbortable(): typeof fetch {
  return async (_url, init) => {
    return new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal | undefined;
      if (!signal) {
        reject(new Error('No abort signal provided'));
        return;
      }
      if (signal.aborted) {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('fetchRawReport: returns rawRequest containing report ID and dates', async () => {
  const result = await fetchRawReport(
    'Profit and Loss',
    '20200401',
    '20210331',
    { fetchFn: mockOk('<ENVELOPE/>') },
  );

  assert.ok(result.rawRequest.includes('Profit and Loss'));
  assert.ok(result.rawRequest.includes('20200401'));
  assert.ok(result.rawRequest.includes('20210331'));
});

test('fetchRawReport: returns rawResponse exactly as received', async () => {
  const body = '<ENVELOPE><BODY><DATA><COLLECTION/></DATA></BODY></ENVELOPE>';
  const result = await fetchRawReport(
    'Balance Sheet',
    '20210401',
    '20220331',
    { fetchFn: mockOk(body) },
  );

  assert.equal(result.rawResponse, body);
});

test('fetchRawReport: request XML contains SVFROMDATE and SVTODATE', async () => {
  let captured = '';
  const spy: typeof fetch = async (_url, init) => {
    captured = (init?.body as string) ?? '';
    return new Response('<ENVELOPE/>', { status: 200 });
  };

  await fetchRawReport('Balance Sheet', '20210401', '20220331', { fetchFn: spy });

  assert.ok(captured.includes('<SVFROMDATE type="Date">20210401</SVFROMDATE>'));
  assert.ok(captured.includes('<SVTODATE type="Date">20220331</SVTODATE>'));
  assert.ok(captured.includes('<REPORTNAME>Balance Sheet</REPORTNAME>'));
});

test('fetchRawReport: request uses POST method with XML content-type', async () => {
  let method = '';
  let contentType = '';
  const spy: typeof fetch = async (_url, init) => {
    method      = init?.method ?? '';
    contentType = (init?.headers as Record<string, string>)?.['Content-Type'] ?? '';
    return new Response('<ENVELOPE/>', { status: 200 });
  };

  await fetchRawReport('Profit and Loss', '20200401', '20210331', { fetchFn: spy });

  assert.equal(method,      'POST');
  assert.equal(contentType, 'text/xml');
});

test('fetchRawReport: throws TallyResponseError on HTTP 500', async () => {
  await assert.rejects(
    () => fetchRawReport('Profit and Loss', '20200401', '20210331', {
      fetchFn: mockStatus(500),
    }),
    { name: 'TallyResponseError' },
  );
});

test('fetchRawReport: throws TallyResponseError on HTTP 404', async () => {
  await assert.rejects(
    () => fetchRawReport('Profit and Loss', '20200401', '20210331', {
      fetchFn: mockStatus(404),
    }),
    { name: 'TallyResponseError' },
  );
});

test('fetchRawReport: throws TallyConnectionError on network error', async () => {
  await assert.rejects(
    () => fetchRawReport('Profit and Loss', '20200401', '20210331', {
      fetchFn: mockNetworkError('ECONNREFUSED'),
    }),
    { name: 'TallyConnectionError' },
  );
});

test('fetchRawReport: throws TallyConnectionError on timeout', async () => {
  await assert.rejects(
    () => fetchRawReport('Profit and Loss', '20200401', '20210331', {
      fetchFn: mockAbortable(),
      timeoutMs: 50,
    }),
    { name: 'TallyConnectionError' },
  );
});

test('fetchRawReport: error message contains host and port on connection failure', async () => {
  let caught: Error | null = null;
  try {
    await fetchRawReport('Profit and Loss', '20200401', '20210331', {
      fetchFn:  mockNetworkError('ECONNREFUSED'),
      host:     '127.0.0.1',
      port:     9001,
    });
  } catch (err) {
    caught = err as Error;
  }

  assert.ok(caught !== null, 'Expected an error to be thrown');
  assert.equal(caught.name, 'TallyConnectionError');
  assert.ok(caught.message.includes('127.0.0.1'));
  assert.ok(caught.message.includes('9001'));
});
