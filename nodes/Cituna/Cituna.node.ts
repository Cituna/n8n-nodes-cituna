import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

import { brandField, searchBrands, toDomain } from '../shared/brand';
import { operations } from './operations';

export class Cituna implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Cituna',
		name: 'cituna',
		icon: { light: 'file:../../icons/cituna.svg', dark: 'file:../../icons/cituna.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Track how AI engines such as ChatGPT mention and cite your brand',
		defaults: {
			name: 'Cituna',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'citunaApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Article',
						value: 'article',
						description: 'An article AutoSEO wrote for a brand',
					},
					{
						name: 'Citation Source',
						value: 'citationSource',
						description: 'A website the AI engines cite when they answer your prompts',
					},
					{
						name: 'Gap',
						value: 'gap',
						description: 'Something to fix so AI engines cite the brand more often',
					},
					{
						name: 'Scan',
						value: 'scan',
						description: 'A new measurement of a brand across the AI engines',
					},
					{
						name: 'Visibility',
						value: 'visibility',
						description: 'The score and answers from the latest scan of a brand',
					},
				],
				default: 'visibility',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['article'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many articles',
						description: 'Retrieve a list of the articles AutoSEO wrote, newest first',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['citationSource'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many citation sources',
						description:
							'Retrieve a list of the websites AI engines cite, and whether your brand is on them',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['gap'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many gaps',
						description: 'Retrieve a list of what to fix, from the latest scan',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['scan'] } },
				options: [
					{
						name: 'Run',
						value: 'run',
						action: 'Run scan using your plan allowance',
						description:
							"Ask the AI engines again and wait for the result. Uses your plan's scan allowance.",
					},
				],
				default: 'run',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['visibility'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get visibility',
						description: 'Retrieve the score, and which engines cite the brand for each prompt',
					},
				],
				default: 'get',
			},
			{
				displayName:
					"Each run uses your Cituna plan's scan allowance and takes a few minutes. A website you do not track yet is added to your brands.",
				name: 'scanNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { resource: ['scan'] } },
			},
			brandField,
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				displayOptions: { show: { operation: ['getAll'] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { operation: ['getAll'], returnAll: [false] } },
			},
			{
				displayName: 'Simplify',
				name: 'simplify',
				type: 'boolean',
				default: true,
				description:
					'Whether to return a simplified version of the response instead of the raw data',
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['article'] } },
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'All', value: 'all' },
							{ name: 'Live', value: 'live' },
							{ name: 'Needs a Fix', value: 'attention' },
							{ name: 'Rejected', value: 'rejected' },
							{ name: 'To Review', value: 'review' },
						],
						default: 'all',
						description: 'Return only the articles at this stage',
					},
				],
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['citationSource'] } },
				options: [
					{
						displayName: 'Engine',
						name: 'engine',
						type: 'options',
						options: [
							{ name: 'All Engines', value: '' },
							{ name: 'ChatGPT', value: 'chatgpt' },
							{ name: 'Claude', value: 'claude' },
							{ name: 'Gemini', value: 'gemini' },
							{ name: 'Google AI Mode', value: 'aimode' },
							{ name: 'Google AI Overviews', value: 'aioverviews' },
							{ name: 'Grok', value: 'grok' },
							{ name: 'Perplexity', value: 'perplexity' },
						],
						default: '',
						description: 'Count only the answers of this engine',
					},
					{
						displayName: 'Only Gaps',
						name: 'onlyGaps',
						type: 'boolean',
						default: true,
						description:
							'Whether to return only the websites Cituna read in full without finding your brand',
					},
					{
						displayName: 'Period',
						name: 'period',
						type: 'options',
						options: [
							{ name: 'All Time', value: 'all' },
							{ name: 'Last 30 Days', value: '30d' },
							{ name: 'Last 7 Days', value: '7d' },
							{ name: 'Today', value: 'today' },
						],
						default: '30d',
						description: 'Count the scans from this period',
					},
				],
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'collection',
				placeholder: 'Add Filter',
				default: {},
				displayOptions: { show: { resource: ['gap'] } },
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'Done', value: 'done' },
							{ name: 'In Progress', value: 'doing' },
							{ name: 'To Do', value: 'todo' },
						],
						default: 'todo',
						description: 'Return only the gaps with this status',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { resource: ['scan'] } },
				options: [
					{
						displayName: 'Scan Fresh Anyway',
						name: 'fresh',
						type: 'boolean',
						default: true,
						description:
							'Whether to scan again even if this brand was already scanned today. Uses one on-demand scan.',
					},
				],
			},
		],
	};

	methods = {
		listSearch: { searchBrands },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const brand = this.getNodeParameter('brand', i, '', { extractValue: true });
				const data: IDataObject | IDataObject[] = await operations[resource].call(
					this,
					toDomain(this, brand, i),
					i,
				);
				returnData.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(data), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
