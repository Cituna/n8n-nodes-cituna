// The API lives beside this package in Cituna's own repository. Here, every route the nodes
// call is checked against it: same verb, and open to an API key.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { poller, run, searchBrands, stream } from './context.mjs';

const { CitunaApi } = createRequire(import.meta.url)(
	'../dist/credentials/CitunaApi.credentials.js',
);
const api = new URL('../../api/', import.meta.url);
const skip = existsSync(api) ? false : 'the API is not in this repository';

/** Every request the package can send, taken from the nodes themselves. */
async function everyRequest() {
	const body = {
		found: true,
		brand: {},
		score: {},
		engines: [],
		prompts: [],
		scanId: 's1',
		gaps: [],
		targets: [],
		targetCounts: {},
		articles: [],
		brands: [],
		scans: [],
	};
	const answer = () => ({ body });
	const actions = ['article', 'citationSource', 'gap', 'visibility'];
	const reads = await Promise.all(actions.map((resource) => run({ resource }, answer)));
	const scan = await run({ resource: 'scan' }, () => ({
		body: stream({ type: 'complete', result: {} }),
	}));
	const polling = poller(answer);
	await polling.poll();
	const list = await searchBrands('', answer);
	const { request } = new CitunaApi().test;
	return [...reads, scan, polling, list, { requests: [{ method: 'GET', ...request }] }].flatMap(
		({ requests }) => requests.map(({ method, url }) => ({ method, path: `/api${url}` })),
	);
}

test(
	'every route the package calls exists in the API and accepts an API key',
	{ skip },
	async () => {
		const { apiKeyRouteAllowed } = await import(new URL('src/credentialPolicy.ts', api).href);
		const sources = readdirSync(new URL('src/', api)).filter(
			(file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
		);
		const backend = [
			readFileSync(new URL('server.ts', api), 'utf8'),
			...sources.map((file) => readFileSync(new URL(`src/${file}`, api), 'utf8')),
		].join('\n');
		const routes = [...backend.matchAll(/app\.(get|post)\(\s*["`]([^"`]+)["`]/g)].map(
			([, verb, path]) => ({
				method: verb.toUpperCase(),
				pattern: new RegExp(`^${path.replace(/:[^/]+/g, '[^/]+')}$`),
			}),
		);
		assert.ok(routes.length > 100, `read only ${routes.length} routes from the API`);

		const requests = await everyRequest();
		assert.equal(requests.length, 8);
		for (const { method, path } of requests) {
			const found = routes.some((route) => route.method === method && route.pattern.test(path));
			assert.ok(found, `${method} ${path} is not a route of the API`);
			assert.ok(apiKeyRouteAllowed(method, path), `${method} ${path} refuses API keys`);
		}
	},
);
