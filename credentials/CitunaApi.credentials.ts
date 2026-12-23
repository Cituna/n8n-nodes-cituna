import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class CitunaApi implements ICredentialType {
	name = 'citunaApi';

	displayName = 'Cituna API';

	icon: Icon = { light: 'file:../icons/cituna.svg', dark: 'file:../icons/cituna.dark.svg' };

	documentationUrl = 'https://cituna.com/developers#auth';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'In Cituna, open Integrations, then Claude / MCP access, and click Generate token. The key starts with cituna_sk_.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Not /auth/me: that one answers 200 for a key that does not work.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.cituna.com/api',
			url: '/auth/credential',
		},
		rules: [
			{
				type: 'responseCode',
				properties: {
					value: 401,
					message:
						'Cituna did not accept this key. Generate a new one under Integrations in Cituna and paste it here.',
				},
			},
		],
	};
}
