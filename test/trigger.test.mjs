import assert from 'node:assert/strict';
import { test } from 'node:test';

import { poller } from './context.mjs';

const MINUTE = 60_000;
const ago = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();

const scan = (_id, minutesAgo, extra = {}) => ({
	_id,
	domain: 'acme.com',
	url: 'https://acme.com',
	score: 60,
	seo_score: 80,
	geo_score: 70,
	authority_score: null,
	createdAt: ago(minutesAgo),
	scoringEpoch: 9,
	promptSetHash: 'p1',
	marketKey: 'us|en',
	...extra,
});

/** A brand whose history the test can add to between polls. */
function brand(scans, options) {
	const history = { ok: true, scans };
	return { history, ...poller(() => ({ body: history }), options) };
}

test('starts the workflow once for each new scan, never for the ones already there', async () => {
	const { history, poll, requests } = brand([scan('old', 600)]);
	assert.equal(await poll(), null);
	assert.equal(await poll(), null);
	history.scans.push(scan('new', 5));
	assert.deepEqual(
		(await poll()).map((item) => item.scanId),
		['new'],
	);
	assert.equal(await poll(), null);
	assert.equal(requests[0].method, 'GET');
	assert.equal(requests[0].url, '/history/acme.com');
});

test('the first scan ever of a new brand starts the workflow', async () => {
	const { history, poll } = brand([]);
	assert.equal(await poll(), null);
	history.scans.push(scan('first', 1));
	assert.deepEqual(
		(await poll()).map((item) => [item.scanId, item.previousScore]),
		[['first', null]],
	);
});

test('scans that finished between two polls all arrive, oldest first', async () => {
	const { history, poll } = brand([scan('old', 600)]);
	await poll();
	history.scans.push(scan('a', 90), scan('b', 30));
	assert.deepEqual(
		(await poll()).map((item) => item.scanId),
		['a', 'b'],
	);
});

test('waits for answers that are still arriving, then gives the final score', async () => {
	const { history, poll } = brand([scan('old', 600)]);
	await poll();
	history.scans.push(scan('new', 3, { score: 40, pending_keys: ['gemini|p1'] }));
	assert.equal(await poll(), null);
	history.scans[1] = { ...history.scans[1], score: 66, pending_keys: [] };
	const [item] = await poll();
	assert.equal(item.score, 66);
	assert.equal(item.scoreChange, 6);
	assert.equal(item.isPartial, false);
	assert.equal(await poll(), null);
});

test('stops waiting after an hour and says the scan is partial', async () => {
	const { history, poll } = brand([scan('old', 600)]);
	await poll();
	history.scans.push(scan('stuck', 61, { pending_keys: ['gemini|p1'] }));
	const [item] = await poll();
	assert.equal(item.scanId, 'stuck');
	assert.equal(item.isPartial, true);
	assert.equal(item.scoreChange, null);
});

test('compares the score only with a complete scan measured the same way', async () => {
	const cases = [
		[{}, 55, 5],
		[{ promptSetHash: 'other prompts' }, null, null],
		[{ marketKey: 'fr|fr' }, null, null],
		[{ scoringEpoch: 8 }, null, null],
		[{ coverageShort: true }, null, null],
		[{ promptSlice: { asked: 3, of: 10 } }, null, null],
		[{ scanScope: 'free_look' }, null, null],
		[{ score: null }, null, null],
	];
	for (const [difference, previousScore, scoreChange] of cases) {
		const { history, poll } = brand([scan('old', 600, { score: 55, ...difference })]);
		await poll();
		history.scans.push(scan('new', 5));
		const [item] = await poll();
		assert.deepEqual(
			[item.previousScore, item.scoreChange],
			[previousScore, scoreChange],
			JSON.stringify(difference),
		);
	}
});

test('looks past a partial scan to the last complete one', async () => {
	const { history, poll } = brand([
		scan('complete', 900, { score: 50 }),
		scan('partial', 600, { score: 10, coverageShort: true }),
	]);
	await poll();
	history.scans.push(scan('new', 5));
	assert.equal((await poll())[0].previousScore, 50);
});

test('a report made for a prospect does not start the workflow', async () => {
	const { history, poll } = brand([scan('old', 600)]);
	await poll();
	history.scans.push(scan('pitch', 5, { prospect: true }));
	assert.equal(await poll(), null);
});

test('choosing another brand starts over instead of replaying its past', async () => {
	const memory = { domain: 'globex.com', lastScanAt: 0 };
	const { history, poll } = brand([scan('old', 600)], { memory });
	assert.equal(await poll(), null);
	history.scans.push(scan('new', 5));
	assert.equal((await poll()).length, 1);
});

/** n8n 2.50 makes one check at activation, then forgets what the trigger noted in its own memory. */
const activate = (scans, { memory, ...options }) =>
	brand(scans, { ...options, memory: { ...memory } }).poll();

test('a scan that finishes between activation and the first scheduled check is not lost', async () => {
	const scans = [scan('old', 600)];
	const options = { memory: {}, shared: {} };
	assert.equal(await activate(scans, options), null);
	scans.push(scan('new', 5));
	const { poll } = brand(scans, options);
	assert.deepEqual(
		(await poll()).map((item) => item.scanId),
		['new'],
	);
	assert.equal(await poll(), null);
});

test('nor is one that finishes right after the workflow moves to another brand', async () => {
	const scans = [scan('old', 600)];
	const options = {
		memory: { domain: 'globex.com', lastScanAt: 5 },
		shared: { 'cituna-node-1': { domain: 'globex.com', lastScanAt: 1, replaces: 'x' } },
	};
	assert.equal(await activate(scans, options), null);
	scans.push(scan('new', 5));
	assert.equal((await brand(scans, options).poll()).length, 1);
});

test('moving back to an earlier brand does not replay its scans', async () => {
	const scans = [scan('old', 600)];
	const options = { memory: {}, shared: {} };
	await activate(scans, options);
	scans.push(scan('seen', 300), scan('also seen', 200));
	options.memory = { domain: 'globex.com', lastScanAt: 5 };
	assert.equal(await brand(scans, options).poll(), null);
});

test('two triggers in one workflow keep their own place', async () => {
	const shared = {
		'cituna-node-2': { domain: 'acme.com', lastScanAt: 0, replaces: 'undefined undefined' },
	};
	assert.equal(await brand([scan('old', 600)], { memory: {}, shared }).poll(), null);
	assert.deepEqual(Object.keys(shared), ['cituna-node-2', 'cituna-node-1']);
});

test('a read that did not work is reported and loses no scan', async () => {
	const { history, poll } = brand([scan('old', 600)]);
	await poll();
	history.scans.push(scan('new', 5));
	history.ok = false;
	history.message = "Couldn't load this brand's scan history.";
	await assert.rejects(poll(), { message: "Couldn't load this brand's scan history." });
	history.ok = true;
	assert.equal((await poll())[0].scanId, 'new');
});

test('an account with no plan is told so', async () => {
	const { poll } = brand([{ locked: true, domain: 'acme.com' }]);
	await assert.rejects(poll(), { message: 'This Cituna account has no active plan' });
});

test('a test run gives the latest scan and leaves the memory alone', async () => {
	const { memory, poll } = brand([scan('older', 900), scan('latest', 600)], { mode: 'manual' });
	assert.deepEqual(
		(await poll()).map((item) => item.scanId),
		['latest'],
	);
	assert.deepEqual(memory, {});
	await assert.rejects(brand([], { mode: 'manual' }).poll(), {
		message: 'Cituna has no finished scan of acme.com',
	});
});

test('gives only the fields it documents, never the public report token', async () => {
	const { poll } = brand([scan('s1', 5, { shareToken: 'secret', workspaceId: 'w1' })], {
		mode: 'manual',
	});
	const [item] = await poll();
	assert.deepEqual(Object.keys(item), [
		'scanId',
		'domain',
		'url',
		'score',
		'previousScore',
		'scoreChange',
		'seoScore',
		'geoScore',
		'authorityScore',
		'isPartial',
		'finishedAt',
	]);
});
