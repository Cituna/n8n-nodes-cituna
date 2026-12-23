import type {
	Failure,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

// The API host itself. Through cituna.com, a long request can be cut off before its answer.
const BASE_URL = 'https://api.cituna.com/api';
const APP_URL = 'https://cituna.com';
const TIMEOUT_MS = 5 * 60 * 1000;

export type CitunaContext = IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions;

type CitunaRequest = Pick<IHttpRequestOptions, 'body' | 'method' | 'qs' | 'url'>;

interface CitunaResponse {
	statusCode: number;
	headers: IDataObject;
	body: IDataObject | string;
}

export interface Refusal {
	message: string;
	description: string;
	failure?: Failure;
}

const READ_CUT_OFF: Refusal = {
	message: 'The connection to Cituna closed before the answer was complete',
	description: 'Try again in a few minutes.',
};

/** Sends one request, and turns a refusal into a message that says what to do next. */
export async function citunaRequest(
	this: CitunaContext,
	request: CitunaRequest,
	options: { itemIndex?: number; ifCutOff?: Refusal } = {},
): Promise<CitunaResponse> {
	const { itemIndex, ifCutOff = READ_CUT_OFF } = options;
	let response: CitunaResponse;
	try {
		response = await this.helpers.httpRequestWithAuthentication.call(this, 'citunaApi', {
			...request,
			baseURL: BASE_URL,
			headers: { 'X-Cituna-Client': 'n8n' },
			timeout: TIMEOUT_MS,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		});
	} catch (error) {
		// A status, or axios's ERR_BAD_RESPONSE, means the answer began and then stopped. No code means
		// nothing was sent. n8n's own message covers the rest: no credential, no connection, a timeout.
		const { httpCode } = error as NodeApiError;
		const stopped = /^(\d+|ERR_BAD_RESPONSE)$/.test(httpCode ?? '');
		throw new NodeOperationError(this.getNode(), stopped ? ifCutOff.message : (error as Error), {
			description: httpCode ? ifCutOff.description : undefined,
			itemIndex,
		});
	}

	if (response.statusCode >= 400) {
		const body = asObject(response.body);
		throw new NodeApiError(this.getNode(), body as JsonObject, {
			...refusalFor(response.statusCode, body),
			httpCode: String(response.statusCode),
			itemIndex,
		});
	}
	return response;
}

/** Reads one page of data. */
export async function citunaGet(
	this: CitunaContext,
	url: string,
	qs: IDataObject = {},
	itemIndex?: number,
): Promise<IDataObject> {
	const { body } = await citunaRequest.call(this, { method: 'GET', url, qs }, { itemIndex });
	if (typeof body !== 'object' || body === null) {
		throw new NodeOperationError(this.getNode(), 'The answer did not come from Cituna', {
			description: 'Check that no proxy or firewall answers for api.cituna.com, then try again.',
			itemIndex,
		});
	}
	assertReadable(this, body, itemIndex);
	return body;
}

/** An account with no plan and a failed read both arrive as HTTP 200, and neither means "no results". */
export function assertReadable(context: CitunaContext, data: IDataObject, itemIndex?: number) {
	if (data.locked === true) {
		throw new NodeOperationError(context.getNode(), 'This Cituna account has no active plan', {
			description: `Choose a plan at ${APP_URL}/pricing, then run this again.`,
			itemIndex,
		});
	}
	if (data.ok === false) {
		throw new NodeOperationError(
			context.getNode(),
			String(data.message ?? data.error ?? 'Cituna could not read this just now'),
			{
				description: 'Try again in a few minutes.',
				failure: { cause: 'temporarily-unavailable' },
				itemIndex,
			},
		);
	}
}

function asObject(body: unknown): IDataObject {
	return typeof body === 'object' && body !== null ? (body as IDataObject) : {};
}

function refusalFor(statusCode: number, body: IDataObject): Refusal {
	const said = typeof body.error === 'string' ? body.error : '';

	if (statusCode === 401) {
		return {
			message: 'Cituna did not accept this API key',
			description:
				'In Cituna, open Integrations, then Claude / MCP access, generate a new key and update the credential.',
			failure: { cause: 'credential-invalid' },
		};
	}
	if (statusCode === 402 || body.code === 'ondemand_exhausted') {
		const page = typeof body.upgrade === 'string' ? body.upgrade : '/pricing';
		return {
			message: said || 'Your Cituna plan does not cover this',
			description: `See your options at ${APP_URL}${page}.`,
		};
	}
	if (body.code === 'cadence_scan_done') {
		return {
			message: said || 'This brand was scanned a few hours ago',
			description:
				'To scan it again now, turn on Scan Fresh Anyway under Options. That uses one on-demand scan.',
		};
	}
	if (statusCode === 429) {
		const seconds = Number(body.retryAfterSec) || 60;
		return {
			message: said || 'This account is sending requests to Cituna too quickly',
			description: `Wait ${seconds} seconds, then try again.`,
			failure: { cause: 'rate-limited', retryAfterMs: seconds * 1000 },
		};
	}
	if (statusCode >= 500) {
		return {
			message: said || 'Cituna could not answer just now',
			description: 'Try again in a few minutes.',
			failure: { cause: 'temporarily-unavailable' },
		};
	}
	return {
		message: said || 'Cituna did not accept this request',
		description: 'Check the values in this node, then try again.',
	};
}
