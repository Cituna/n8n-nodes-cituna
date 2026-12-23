import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { CitunaApi } = createRequire(import.meta.url)(
	'../dist/credentials/CitunaApi.credentials.js',
);
const credential = new CitunaApi();

test('the key is a hidden, required field sent as a bearer token', () => {
	assert.equal(credential.properties.length, 1);
	const [key] = credential.properties;
	assert.equal(key.name, 'apiKey');
	assert.equal(key.required, true);
	assert.equal(key.typeOptions.password, true);
	assert.deepEqual(credential.authenticate.properties, {
		headers: { Authorization: '=Bearer {{$credentials.apiKey}}' },
	});
});

test('the credential test asks the route that refuses a key that does not work', () => {
	const { request, rules } = credential.test;
	assert.equal(`${request.baseURL}${request.url}`, 'https://api.cituna.com/api/auth/credential');
	const [rule] = rules;
	assert.equal(rule.properties.value, 401);
	assert.match(rule.properties.message, /Generate a new one/);
});
