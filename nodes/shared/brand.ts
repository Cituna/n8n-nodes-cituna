import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { citunaGet, type CitunaContext } from './request';

export const brandField: INodeProperties = {
	displayName: 'Brand',
	name: 'brand',
	type: 'resourceLocator',
	required: true,
	default: { mode: 'list', value: '' },
	description: 'The brand in your Cituna account',
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			placeholder: 'Select a brand...',
			typeOptions: {
				searchListMethod: 'searchBrands',
				searchable: true,
			},
		},
		{
			displayName: 'By Domain',
			name: 'domain',
			type: 'string',
			placeholder: 'e.g. example.com',
			validation: [
				{
					type: 'regex',
					properties: {
						regex: '^\\s*\\S+\\.\\S+\\s*$',
						errorMessage: 'Enter a domain, such as example.com',
					},
				},
			],
		},
	],
};

/** Fills the brand list. A brand's domain is its value: Cituna keeps one brand per domain. */
export async function searchBrands(
	this: ILoadOptionsFunctions,
	filter = '',
): Promise<INodeListSearchResult> {
	const { brands } = await citunaGet.call(this, '/projects');
	const results = (brands as IDataObject[]).map(({ name, domain }) => ({
		name: name && name !== domain ? `${name} (${domain})` : String(domain),
		value: String(domain),
	}));
	return {
		results: results.filter((brand) => brand.name.toLowerCase().includes(filter.toLowerCase())),
	};
}

/** "https://www.Example.com/shop" and "example.com" are the same brand to Cituna. */
export function toDomain(context: CitunaContext, value: unknown, itemIndex?: number): string {
	const domain = String(value ?? '')
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, '')
		.replace(/^www\./, '')
		.split(/[/?#]/)[0];
	if (!domain.includes('.')) {
		throw new NodeOperationError(context.getNode(), 'No brand is selected', {
			description: 'Select a brand from the list, or enter its domain, such as example.com.',
			itemIndex,
		});
	}
	return domain;
}

export function noScanYet(context: CitunaContext, domain: string, itemIndex?: number) {
	return new NodeOperationError(context.getNode(), `Cituna has no finished scan of ${domain}`, {
		description:
			'Check that the domain matches a brand in your Cituna account. If it does, run a scan first.',
		itemIndex,
	});
}
