// The README's workflow has to load in n8n with every field where the nodes expect it.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { action, trigger } from './context.mjs';

const { NodeHelpers } = createRequire(import.meta.url)('n8n-workflow');
const folder = new URL('../examples/', import.meta.url);
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const ours = {
	'n8n-nodes-cituna.cituna': action.description,
	'n8n-nodes-cituna.citunaTrigger': trigger.description,
};

for (const file of readdirSync(folder)) {
	const { nodes, connections } = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));

	test(`${file}: every field is one the nodes have`, () => {
		const cituna = nodes.filter((node) => node.type.startsWith('n8n-nodes-cituna.'));
		assert.ok(cituna.length > 0);
		for (const node of cituna) {
			const description = ours[node.type];
			const { pollTimes, ...own } = node.parameters; // n8n adds the poll times itself
			// n8n drops a field that does not exist, or that these choices hide.
			const read = NodeHelpers.getNodeParameters(
				description.properties,
				own,
				true,
				false,
				node,
				description,
			);
			for (const [field, value] of Object.entries(own)) assert.deepEqual(read[field], value, field);
		}
	});

	test(`${file}: is in the README, whole, and carries no credential`, () => {
		assert.ok(readme.includes(`(examples/${file})`));
		const names = nodes.map(({ name }) => name);
		for (const [from, { main }] of Object.entries(connections)) {
			for (const name of [from, ...main.flat().map(({ node }) => node)]) {
				assert.ok(names.includes(name), `${name} is not in the workflow`);
			}
		}
		for (const node of nodes) {
			assert.equal(node.credentials, undefined);
			assert.ok(readme.includes(`**${node.name}**`), `the README does not mention ${node.name}`);
		}
	});
}
