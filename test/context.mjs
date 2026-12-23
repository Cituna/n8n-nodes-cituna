// A stand-in for the parts of n8n a node talks to. Parameters go through n8n's own resolver,
// so a field that is hidden or has no default fails here as it would in the editor.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { NodeApiError, NodeHelpers } = require('n8n-workflow');
const { Cituna } = require('../dist/nodes/Cituna/Cituna.node.js');
const { CitunaTrigger } = require('../dist/nodes/CitunaTrigger/CitunaTrigger.node.js');

export const action = new Cituna();
export const trigger = new CitunaTrigger();

export const byDomain = (value) => ({ __rl: true, mode: 'domain', value });

function base(node, parameters, answer) {
	const { description } = node;
	const values = { brand: byDomain('acme.com'), ...parameters };
	const resolved = NodeHelpers.getNodeParameters(
		description.properties,
		values,
		true,
		false,
		{ typeVersion: 1 },
		description,
	);
	const read = (name, options) => {
		if (!(name in resolved)) throw new Error(`Could not get parameter "${name}"`);
		return options?.extractValue ? resolved[name].value : resolved[name];
	};
	const requests = [];
	const context = {
		getNode: () => ({
			id: 'node-1',
			name: description.displayName,
			type: description.name,
			typeVersion: 1,
		}),
		helpers: {
			async httpRequestWithAuthentication(credential, request) {
				requests.push({ credential, ...request });
				try {
					const { statusCode = 200, headers = {}, body } = await answer(request, requests.length);
					return { statusCode, headers, body };
				} catch (error) {
					throw new NodeApiError(context.getNode(), error); // n8n wraps whatever stopped the request
				}
			},
			returnJsonArray: (data) => [data].flat().map((json) => ({ json })),
			constructExecutionMetaData: (items, { itemData }) =>
				items.map((item) => ({ ...item, pairedItem: itemData })),
		},
	};
	return { context, read, requests };
}

/** Runs the action node and gives back its output, the requests it sent and its hints. */
export async function run(parameters, answer, { items = 1, continueOnFail = false } = {}) {
	const { context, read, requests } = base(action, parameters, answer);
	const hints = [];
	Object.assign(context, {
		getInputData: () => Array.from({ length: items }, () => ({ json: {} })),
		getNodeParameter: (name, _item, _fallback, options) => read(name, options),
		continueOnFail: () => continueOnFail,
		addExecutionHints: (...added) => hints.push(...added),
	});
	const [output] = await action.execute.call(context);
	return { output, rows: output.map((item) => item.json), requests, hints };
}

/** A trigger that keeps its memory between polls, as n8n does. `shared` is the whole workflow's. */
export function poller(
	answer,
	{ mode = 'trigger', memory = {}, shared = {}, brand = 'acme.com' } = {},
) {
	const { context, read, requests } = base(trigger, { brand: byDomain(brand) }, answer);
	Object.assign(context, {
		getNodeParameter: (name, _fallback, options) => read(name, options),
		getMode: () => mode,
		getWorkflowStaticData: (type) => (type === 'node' ? memory : shared),
	});
	return {
		memory,
		shared,
		requests,
		async poll() {
			const result = await trigger.poll.call(context);
			return result && result[0].map((item) => item.json);
		},
	};
}

export async function searchBrands(filter, answer) {
	const { context, requests } = base(action, {}, answer);
	const { results } = await action.methods.listSearch.searchBrands.call(context, filter);
	return { results, requests };
}

/** The scan's answer: one event per step, then the frame that ends it. */
export const stream = (...frames) =>
	[
		': hb',
		...frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}`),
		'',
	].join('\n\n');
