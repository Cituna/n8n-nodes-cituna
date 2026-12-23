import assert from 'node:assert/strict';
import { test } from 'node:test';

import { action, byDomain, run, searchBrands, stream } from './context.mjs';

const say =
	(body, extra = {}) =>
	() => ({ body, ...extra });
const get = (resource, parameters) => ({ resource, operation: 'getAll', ...parameters });
const fails = (error) => () => {
	throw error;
};

// The errors n8n 2.50 really passes on in these cases.
const STOPPED_HALFWAY = Object.assign(new Error('stream has been aborted'), {
	code: 'ERR_BAD_RESPONSE',
	status: 200,
});
const CONNECTION_RESET = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
const NO_CREDENTIAL = 'Node does not have any credentials set';

test('every request goes to the API host with time to answer, and carries the credential', async () => {
	const { requests } = await run(get('gap'), say({ scanId: 's1', gaps: [] }));
	assert.equal(requests.length, 1);
	assert.equal(requests[0].credential, 'citunaApi');
	assert.equal(requests[0].baseURL, 'https://api.cituna.com/api');
	assert.ok(requests[0].timeout > 30_000);
});

// ─── Visibility ──────────────────────────────────────────────────────────────

const visibility = {
	found: true,
	brand: { id: 'b1', name: 'Acme', domain: 'acme.com' },
	score: { value: 62, label: 'Decent', note: null, measuredAt: '2026-12-23T06:00:00.000Z' },
	engines: ['chatgpt', 'gemini', 'grok'],
	prompts: [
		{
			prompt: 'best anvils',
			cells: {
				chatgpt: { cited: true, mentioned: true, status: 'cited' },
				gemini: { cited: false, mentioned: false, status: 'empty' },
				grok: { cited: null, status: 'pending' },
			},
		},
		{
			prompt: 'anvil prices',
			cells: {
				chatgpt: { cited: true, mentioned: false, status: 'cited' },
				gemini: { cited: false, mentioned: true, status: 'answered' },
				grok: { cited: null, status: 'unavailable' },
			},
		},
	],
};

test('visibility: gives the score, and what each engine and prompt found', async () => {
	const { rows, requests } = await run({ resource: 'visibility' }, say(visibility));
	assert.equal(requests[0].url, '/visibility');
	assert.deepEqual(requests[0].qs, { domain: 'acme.com' });
	assert.deepEqual(rows, [
		{
			domain: 'acme.com',
			brand: 'Acme',
			score: 62,
			scoreLabel: 'Decent',
			scoreNote: null,
			measuredAt: '2026-12-23T06:00:00.000Z',
			engines: [
				{ engine: 'chatgpt', cited: 2, mentioned: 1, tested: 2 },
				{ engine: 'gemini', cited: 0, mentioned: 1, tested: 2 },
				{ engine: 'grok', cited: null, mentioned: null, tested: 0 },
			],
			prompts: [
				{
					prompt: 'best anvils',
					citedBy: ['chatgpt'],
					mentionedBy: ['chatgpt'],
					testedBy: ['chatgpt', 'gemini'],
				},
				{
					prompt: 'anvil prices',
					citedBy: ['chatgpt'],
					mentionedBy: ['gemini'],
					testedBy: ['chatgpt', 'gemini'],
				},
			],
		},
	]);
});

test('visibility: gives the full answer when Simplify is off', async () => {
	const { rows } = await run({ resource: 'visibility', simplify: false }, say(visibility));
	assert.deepEqual(rows, [visibility]);
});

test('visibility: a brand without a scan is a clear message, not an empty result', async () => {
	await assert.rejects(run({ resource: 'visibility' }, say({ found: false, prompts: [] })), {
		message: 'Cituna has no finished scan of acme.com',
		description: /run a scan first/,
	});
});

// ─── Gap ─────────────────────────────────────────────────────────────────────

const gap = (gapKey, status) => ({
	gapKey,
	status,
	source: 'audit',
	title: `Fix ${gapKey}`,
	category: 'content',
	impact: 'large',
	effort: 'hours',
	confidence: 'high',
	fix: 'Add a comparison table.',
	where: 'https://acme.com/anvils',
});
const gaps = { scanId: 's1', gaps: [gap('g1', 'todo'), gap('g2', 'done'), gap('g3', 'todo')] };

test('gap: lists what to fix, up to the limit', async () => {
	const { rows, requests } = await run(get('gap', { limit: 2 }), say(gaps));
	assert.equal(requests[0].url, '/gaps/acme.com');
	assert.deepEqual(
		rows.map((row) => row.gapKey),
		['g1', 'g2'],
	);
	assert.deepEqual(rows[0], {
		gapKey: 'g1',
		title: 'Fix g1',
		status: 'todo',
		category: 'content',
		impact: 'large',
		effort: 'hours',
		confidence: 'high',
		fix: 'Add a comparison table.',
		where: 'https://acme.com/anvils',
		how: null,
	});
});

test('gap: the status filter applies before the limit', async () => {
	const { rows } = await run(get('gap', { limit: 2, filters: { status: 'todo' } }), say(gaps));
	assert.deepEqual(
		rows.map((row) => row.gapKey),
		['g1', 'g3'],
	);
});

test('gap: a brand that was never scanned does not read as "nothing to fix"', async () => {
	await assert.rejects(run(get('gap'), say({ scanId: null, count: 0, gaps: [] })), {
		message: 'Cituna has no finished scan of acme.com',
	});
});

test('gap: a scanned brand with nothing left to fix gives no items', async () => {
	const { rows } = await run(get('gap'), say({ scanId: 's1', count: 0, gaps: [] }));
	assert.deepEqual(rows, []);
});

// ─── Citation source ─────────────────────────────────────────────────────────

const hosts = (count, presence) =>
	Array.from({ length: count }, (_, i) => ({
		host: `site${i}.com`,
		kind: 'roundup',
		count: count - i,
		you: 0,
		presence,
		rivals: ['Globex'],
		engines: ['chatgpt'],
		queries: ['best anvils'],
		urls: [`https://site${i}.com/best-anvils`],
	}));

/** Serves the list the way the API does: one page at a time, at most 100 sites. */
function sourcePages(targets, extra = {}) {
	return ({ qs }) => {
		const pool = qs.gapsOnly ? targets.filter((target) => target.presence === 'absent') : targets;
		const absent = targets.filter((target) => target.presence === 'absent').length;
		return {
			body: {
				scans: 12,
				outreach: { 'site1.com': 'pitched' },
				targets: pool.slice(qs.offset, qs.offset + Math.min(qs.limit, 100)),
				targetCounts: { total: targets.length, absent, unknown: 0 },
				...extra,
			},
		};
	};
}

test('citation source: says where the brand is missing and what you already did about it', async () => {
	const { rows, requests } = await run(
		get('citationSource', { limit: 2 }),
		sourcePages(hosts(5, 'absent')),
	);
	assert.deepEqual(requests[0].qs, {
		domain: 'acme.com',
		range: '30d',
		limit: 2,
		offset: 0,
		slim: 1,
	});
	assert.deepEqual(rows[1], {
		host: 'site1.com',
		type: 'roundup',
		citations: 4,
		yourBrand: 'absent',
		isGap: true,
		rivals: ['Globex'],
		engines: ['chatgpt'],
		prompts: ['best anvils'],
		urls: ['https://site1.com/best-anvils'],
		outreachStatus: 'pitched',
	});
	assert.equal(rows[0].outreachStatus, 'none');
});

test('citation source: Return All reads every page, once each', async () => {
	const { rows, requests } = await run(
		get('citationSource', { returnAll: true }),
		sourcePages(hosts(230, 'linked')),
	);
	assert.deepEqual(
		requests.map((request) => request.qs.offset),
		[0, 100, 200],
	);
	assert.equal(new Set(rows.map((row) => row.host)).size, 230);
});

test('citation source: a page Cituna has not read is never called a gap', async () => {
	for (const presence of ['unknown', 'unreachable', 'mentioned', 'linked']) {
		const { rows } = await run(get('citationSource'), sourcePages(hosts(1, presence)));
		assert.equal(rows[0].isGap, false, presence);
	}
});

test('citation source: the filters reach the API', async () => {
	const mixed = [...hosts(3, 'absent'), ...hosts(3, 'linked')];
	const { rows, requests } = await run(
		get('citationSource', {
			returnAll: true,
			filters: { engine: 'perplexity', onlyGaps: true, period: '7d' },
		}),
		sourcePages(mixed),
	);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].qs.engine, 'perplexity');
	assert.equal(requests[0].qs.gapsOnly, 1);
	assert.equal(requests[0].qs.range, '7d');
	assert.equal(rows.length, 3);
});

test('citation source: an empty list explains itself when the period has no scan', async () => {
	const { rows, hints } = await run(get('citationSource'), sourcePages([], { scans: 0 }));
	assert.deepEqual(rows, []);
	assert.match(hints[0].message, /no scan of acme\.com in this period/);
});

// ─── Article ─────────────────────────────────────────────────────────────────

function articlePages(total) {
	const all = Array.from({ length: total }, (_, i) => ({
		id: `a${i}`,
		title: `Article ${i}`,
		status: 'published',
		wpLink: `https://acme.com/blog/${i}`,
		provenance: { topic: 'anvils', keyword: { text: 'best anvils' } },
		createdAt: '2026-12-20T09:00:00.000Z',
	}));
	return ({ qs }) => {
		const start = Number(qs.before ?? 0);
		const end = start + Math.min(qs.limit, 50);
		return { body: { articles: all.slice(start, end), next: end < total ? String(end) : null } };
	};
}

test('article: follows the pages until it has them all', async () => {
	const { rows, requests } = await run(get('article', { returnAll: true }), articlePages(120));
	assert.equal(requests[0].url, '/autoseo/articles');
	assert.deepEqual(
		requests.map((request) => request.qs.before),
		[undefined, '50', '100'],
	);
	assert.equal(new Set(rows.map((row) => row.id)).size, 120);
	assert.deepEqual(rows[0], {
		id: 'a0',
		title: 'Article 0',
		url: 'https://acme.com/blog/0',
		status: 'published',
		keyword: 'best anvils',
		destination: null,
		createdAt: '2026-12-20T09:00:00.000Z',
		publishedAt: null,
		lastSentAt: null,
		editedAt: null,
	});
});

test('article: stops at the limit and passes the status on', async () => {
	const { rows, requests } = await run(
		get('article', { limit: 60, filters: { status: 'live' } }),
		articlePages(120),
	);
	assert.equal(rows.length, 60);
	assert.deepEqual(
		requests.map((request) => [request.qs.status, request.qs.limit]),
		[
			['live', 50],
			['live', 10],
		],
	);
});

// ─── Scan ────────────────────────────────────────────────────────────────────

const scanResult = {
	domain: 'acme.com',
	url: 'https://acme.com',
	score: 62,
	score_label: 'Decent',
	audit: { seo: { score: 80 }, geo: { score: 71 }, authority: { measured: false, score: 0 } },
	stage1: {
		per_engine: [
			{
				engine: 'chatgpt',
				configured: true,
				mode: 'live',
				total: 10,
				cited: 4,
				errors: 1,
				pending: 1,
			},
			{
				engine: 'gemini',
				configured: true,
				mode: 'live',
				total: 10,
				cited: 0,
				errors: 0,
				pending: 0,
			},
			{
				engine: 'grok',
				configured: false,
				mode: 'live',
				total: 10,
				cited: 0,
				errors: 0,
				pending: 0,
			},
			{
				engine: 'claude',
				configured: true,
				mode: 'live',
				total: 10,
				cited: 0,
				errors: 10,
				pending: 0,
			},
		],
		competitors_cited: [{ brand: 'Globex', count: 7, domain: 'globex.com' }],
	},
};
const finished = stream(
	{ type: 'scan_start' },
	{ type: 'engine_done', engine: 'chatgpt' },
	{ type: 'complete', result: scanResult },
);

test('scan: runs one scan and gives its result', async () => {
	const { rows, requests } = await run({ resource: 'scan' }, say(finished));
	assert.equal(requests.length, 1);
	assert.equal(requests[0].method, 'POST');
	assert.equal(requests[0].url, '/scan');
	assert.deepEqual(requests[0].body, { url: 'acme.com' });
	assert.deepEqual(rows, [
		{
			domain: 'acme.com',
			url: 'https://acme.com',
			score: 62,
			scoreLabel: 'Decent',
			seoScore: 80,
			geoScore: 71,
			authorityScore: null,
			engines: [
				{ engine: 'chatgpt', cited: 4, tested: 8, pending: 1 },
				{ engine: 'gemini', cited: 0, tested: 10, pending: 0 },
				{ engine: 'grok', cited: null, tested: 0, pending: 0 },
				{ engine: 'claude', cited: null, tested: 0, pending: 0 },
			],
			competitors: [{ name: 'Globex', citations: 7 }],
			reusedAnswers: false,
		},
	]);
});

test('scan: says when Cituna answered with the scan of this morning', async () => {
	const { rows } = await run(
		{ resource: 'scan' },
		say(finished, { headers: { 'x-cituna-scan-note': 'replay' } }),
	);
	assert.equal(rows[0].reusedAnswers, true);
});

test('scan: the action says that it uses the plan, in the picker and in the node', () => {
	const { properties } = action.description;
	const run = properties
		.flatMap((field) => field.options ?? [])
		.find((option) => option.value === 'run');
	const notice = properties.find((field) => field.type === 'notice');
	assert.match(run.action, /plan allowance/);
	assert.match(run.description, /plan's scan allowance/);
	assert.match(notice.displayName, /plan's scan allowance/);
	assert.deepEqual(notice.displayOptions, { show: { resource: ['scan'] } });
});

test('scan: a brand scanned today is refused with the way to scan it anyway', async () => {
	const refusal = {
		statusCode: 429,
		body: { code: 'cadence_scan_done', error: "Today's scan is already done." },
	};
	await assert.rejects(
		run({ resource: 'scan' }, () => refusal),
		{
			message: "Today's scan is already done.",
			description: /Scan Fresh Anyway.*one on-demand scan/,
		},
	);
	const { requests } = await run({ resource: 'scan', options: { fresh: true } }, say(finished));
	assert.deepEqual(requests[0].body, { url: 'acme.com', fresh: true });
});

test('scan: one that could not finish passes on what Cituna said', async () => {
	const ended = stream(
		{ type: 'scan_start' },
		{ type: 'error', message: 'We could not open acme.com.' },
	);
	await assert.rejects(run({ resource: 'scan' }, say(ended)), {
		message: 'We could not open acme.com.',
	});
});

test('scan: a lost connection says that the scan carries on', async () => {
	await assert.rejects(run({ resource: 'scan' }, say(stream({ type: 'scan_start' }))), {
		message: 'The connection to Cituna closed before the scan finished',
		description: /carries on in Cituna/,
	});
	const { status, ...withoutStatus } = STOPPED_HALFWAY; // as older versions of axios have it
	for (const stopped of [STOPPED_HALFWAY, Object.assign(new Error('aborted'), withoutStatus)]) {
		await assert.rejects(run({ resource: 'scan' }, fails(stopped)), {
			message: 'The connection to Cituna closed before the scan finished',
			description: /carries on in Cituna/,
		});
	}
	await assert.rejects(run({ resource: 'scan' }, fails(CONNECTION_RESET)), {
		message: /closed unexpectedly/,
		description: /carries on in Cituna/,
	});
});

test('a read that stops halfway says so', async () => {
	await assert.rejects(run({ resource: 'visibility' }, fails(STOPPED_HALFWAY)), {
		message: 'The connection to Cituna closed before the answer was complete',
		description: 'Try again in a few minutes.',
	});
});

test('a missing credential keeps what n8n says about it, and says nothing about a scan', async () => {
	await assert.rejects(run({ resource: 'scan' }, fails(new Error(NO_CREDENTIAL))), (error) => {
		assert.equal(error.message, NO_CREDENTIAL);
		assert.ok(!/scan/.test(error.description ?? ''));
		return true;
	});
});

// ─── What the account may do ─────────────────────────────────────────────────

const refusals = [
	{
		when: 'the key is not valid',
		answer: { statusCode: 401, body: { error: 'Not authenticated' } },
		message: 'Cituna did not accept this API key',
		description: /generate a new key/,
		cause: 'credential-invalid',
	},
	{
		when: 'the trial has ended',
		answer: {
			statusCode: 402,
			body: { error: 'Your free trial has ended.', code: 'trial_ended', upgrade: '/pricing' },
		},
		message: 'Your free trial has ended.',
		description: /https:\/\/cituna\.com\/pricing/,
	},
	{
		when: 'the on-demand scans are used up',
		answer: {
			statusCode: 429,
			body: { error: 'You have used your on-demand scans.', code: 'ondemand_exhausted' },
		},
		message: 'You have used your on-demand scans.',
		description: /https:\/\/cituna\.com\/pricing/,
	},
	{
		when: 'requests come too fast',
		answer: { statusCode: 429, body: { error: 'Too many requests.', retryAfterSec: 20 } },
		message: 'Too many requests.',
		description: 'Wait 20 seconds, then try again.',
		cause: 'rate-limited',
	},
	{
		when: 'Cituna is down',
		answer: { statusCode: 502, body: '<html>Bad gateway</html>' },
		message: 'Cituna could not answer just now',
		description: /few minutes/,
		cause: 'temporarily-unavailable',
	},
	{
		when: 'a read did not work, which Cituna answers with 200',
		answer: {
			body: { ok: false, error: 'Your citation sources could not be loaded.', targets: [] },
		},
		message: 'Your citation sources could not be loaded.',
		description: /few minutes/,
		cause: 'temporarily-unavailable',
	},
	{
		when: 'the account has no plan, which Cituna answers with 200',
		answer: { body: { locked: true } },
		message: 'This Cituna account has no active plan',
		description: /https:\/\/cituna\.com\/pricing/,
	},
	{
		when: 'something else answers for the API',
		answer: { body: '<html>Sign in to the office Wi-Fi</html>' },
		message: 'The answer did not come from Cituna',
		description: /proxy or firewall/,
	},
];

for (const { when, answer, message, description, cause } of refusals) {
	test(`says what to do when ${when}`, async () => {
		await assert.rejects(
			run(get('citationSource'), () => answer),
			(error) => {
				assert.equal(error.message, message);
				if (typeof description === 'string') assert.equal(error.description, description);
				else assert.match(error.description, description);
				assert.equal(error.failure?.cause, cause);
				if (answer.statusCode) assert.equal(error.httpCode, String(answer.statusCode));
				assert.equal(error.context.itemIndex, 0);
				return true;
			},
		);
	});
}

test('scan: an account with no plan is told so, not shown an empty scan', async () => {
	const locked = stream({ type: 'complete', result: { locked: true, proof: {} } });
	await assert.rejects(run({ resource: 'scan' }, say(locked)), {
		message: 'This Cituna account has no active plan',
	});
});

// ─── Items and brands ────────────────────────────────────────────────────────

test('with Continue On Fail, one refused item does not stop the others', async () => {
	const answer = (_request, count) =>
		count === 1
			? { statusCode: 500, body: { error: 'Could not load that.' } }
			: { body: visibility };
	const { output } = await run({ resource: 'visibility' }, answer, {
		items: 2,
		continueOnFail: true,
	});
	assert.deepEqual(output[0], { json: { error: 'Could not load that.' }, pairedItem: { item: 0 } });
	assert.equal(output[1].json.score, 62);
	assert.deepEqual(output[1].pairedItem, { item: 1 });
});

test('a pasted web address finds the same brand as its domain', async () => {
	for (const typed of ['acme.com', ' https://www.Acme.com/pricing?x=1 ', 'www.acme.com/']) {
		const { requests } = await run(
			{ resource: 'visibility', brand: byDomain(typed) },
			say(visibility),
		);
		assert.deepEqual(requests[0].qs, { domain: 'acme.com' }, typed);
	}
});

test('no brand means no request', async () => {
	for (const empty of ['', 'acme']) {
		await assert.rejects(
			run({ resource: 'visibility', brand: byDomain(empty) }, () => assert.fail('sent a request')),
			{ message: 'No brand is selected' },
		);
	}
});

test('the brand list shows names and searches by name or domain', async () => {
	const brands = say({
		ok: true,
		brands: [
			{ name: 'Acme', domain: 'acme.com' },
			{ name: 'globex.io', domain: 'globex.io' },
		],
	});
	const all = await searchBrands(undefined, brands);
	assert.equal(all.requests[0].url, '/projects');
	assert.deepEqual(all.results, [
		{ name: 'Acme (acme.com)', value: 'acme.com' },
		{ name: 'globex.io', value: 'globex.io' },
	]);
	assert.deepEqual((await searchBrands('GLOB', brands)).results, [all.results[1]]);
});
