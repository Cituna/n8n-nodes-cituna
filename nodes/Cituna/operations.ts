import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { jsonParse, NodeOperationError } from 'n8n-workflow';

import { noScanYet } from '../shared/brand';
import type { Refusal } from '../shared/request';
import { assertReadable, citunaGet, citunaRequest } from '../shared/request';

type Operation = (
	this: IExecuteFunctions,
	domain: string,
	itemIndex: number,
) => Promise<IDataObject | IDataObject[]>;

const SOURCES_PER_PAGE = 100;
const ARTICLES_PER_PAGE = 50;
const SCAN_CUT_OFF: Refusal = {
	message: 'The connection to Cituna closed before the scan finished',
	description:
		'A scan that has started carries on in Cituna. In a few minutes, read its result with the Visibility resource.',
};

export const operations: Record<string, Operation> = {
	async article(domain, itemIndex) {
		const { status } = this.getNodeParameter('filters', itemIndex) as IDataObject;
		const wanted = howMany(this, itemIndex);
		const articles: IDataObject[] = [];
		let before: unknown;
		do {
			const page = await citunaGet.call(
				this,
				'/autoseo/articles',
				{
					domain,
					status: status ?? 'all',
					limit: Math.min(ARTICLES_PER_PAGE, wanted - articles.length),
					...(before ? { before: String(before) } : {}),
				},
				itemIndex,
			);
			articles.push(...(page.articles as IDataObject[]));
			before = page.next;
		} while (before && articles.length < wanted);
		return this.getNodeParameter('simplify', itemIndex) ? articles.map(simpleArticle) : articles;
	},

	async citationSource(domain, itemIndex) {
		const filters = this.getNodeParameter('filters', itemIndex) as IDataObject;
		const wanted = howMany(this, itemIndex);
		const sources: IDataObject[] = [];
		let available = 0;
		let received = 0;
		do {
			const page = await citunaGet.call(
				this,
				'/sources',
				{
					domain,
					range: filters.period ?? '30d',
					limit: Math.min(SOURCES_PER_PAGE, wanted - sources.length),
					offset: sources.length,
					slim: 1,
					...(filters.engine ? { engine: filters.engine } : {}),
					...(filters.onlyGaps ? { gapsOnly: 1 } : {}),
				},
				itemIndex,
			);
			if (page.scans === 0) {
				this.addExecutionHints({
					message: `Cituna has no scan of ${domain} in this period, so there are no sources to list.`,
					location: 'outputPane',
				});
			}
			const outreach = (page.outreach ?? {}) as IDataObject;
			const targets = page.targets as IDataObject[];
			sources.push(
				...targets.map((target) => ({
					...target,
					outreachStatus: outreach[String(target.host)] ?? 'none',
				})),
			);
			received = targets.length;
			const counts = page.targetCounts as { total: number; absent: number };
			available = filters.onlyGaps ? counts.absent : counts.total;
		} while (received > 0 && sources.length < Math.min(wanted, available));
		return this.getNodeParameter('simplify', itemIndex) ? sources.map(simpleSource) : sources;
	},

	async gap(domain, itemIndex) {
		const { status } = this.getNodeParameter('filters', itemIndex) as IDataObject;
		const data = await citunaGet.call(this, `/gaps/${encodeURIComponent(domain)}`, {}, itemIndex);
		if (!data.scanId) throw noScanYet(this, domain, itemIndex);
		const gaps = (data.gaps as IDataObject[])
			.filter((gap) => !status || gap.status === status)
			.slice(0, howMany(this, itemIndex));
		return this.getNodeParameter('simplify', itemIndex) ? gaps.map(simpleGap) : gaps;
	},

	async scan(domain, itemIndex) {
		const { fresh } = this.getNodeParameter('options', itemIndex) as IDataObject;
		const { body, headers } = await citunaRequest.call(
			this,
			{ method: 'POST', url: '/scan', body: { url: domain, ...(fresh ? { fresh: true } : {}) } },
			{ itemIndex, ifCutOff: SCAN_CUT_OFF },
		);
		const last = lastFrame(String(body));
		if (last?.type !== 'complete') {
			throw new NodeOperationError(
				this.getNode(),
				last ? String(last.message) : SCAN_CUT_OFF.message,
				{ description: last ? undefined : SCAN_CUT_OFF.description, itemIndex },
			);
		}
		const result = last.result as IDataObject;
		assertReadable(this, result, itemIndex);
		return this.getNodeParameter('simplify', itemIndex)
			? { ...simpleScan(result), reusedAnswers: headers['x-cituna-scan-note'] === 'replay' }
			: result;
	},

	async visibility(domain, itemIndex) {
		const data = await citunaGet.call(this, '/visibility', { domain }, itemIndex);
		if (data.found !== true) throw noScanYet(this, domain, itemIndex);
		return this.getNodeParameter('simplify', itemIndex) ? simpleVisibility(data) : data;
	},
};

function howMany(context: IExecuteFunctions, itemIndex: number): number {
	return context.getNodeParameter('returnAll', itemIndex)
		? Infinity
		: (context.getNodeParameter('limit', itemIndex) as number);
}

/** A scan answers as a stream of "data: {json}" lines. The last one says how it ended. */
function lastFrame(stream: string): IDataObject | undefined {
	return stream
		.split('\n')
		.filter((line) => line.startsWith('data:'))
		.map((line) => jsonParse<IDataObject>(line.slice('data:'.length), { fallbackValue: {} }))
		.reverse()
		.find((frame) => frame.type === 'complete' || frame.type === 'error');
}

function simpleArticle(article: IDataObject): IDataObject {
	const from = (article.provenance ?? {}) as Record<string, IDataObject | undefined>;
	return {
		id: article.id,
		title: article.title ?? null,
		url: article.wpLink ?? null,
		status: article.status ?? null,
		keyword: from.keyword?.text ?? from.prompt?.text ?? from.topic ?? null,
		destination: article.destination ?? null,
		createdAt: article.createdAt ?? null,
		publishedAt: article.publishedAt ?? null,
		lastSentAt: article.lastSentAt ?? null,
		editedAt: article.editedAt ?? null,
	};
}

function simpleSource(source: IDataObject): IDataObject {
	return {
		host: source.host,
		type: source.kind,
		citations: source.count,
		yourBrand: source.presence,
		// Only a page Cituna opened and read can be a gap. "unknown" and "unreachable" are not.
		isGap: source.presence === 'absent',
		rivals: source.rivals,
		engines: source.engines,
		prompts: source.queries,
		urls: source.urls,
		outreachStatus: source.outreachStatus,
	};
}

function simpleGap(gap: IDataObject): IDataObject {
	return {
		gapKey: gap.gapKey,
		title: gap.title,
		status: gap.status,
		category: gap.category,
		impact: gap.impact,
		effort: gap.effort,
		confidence: gap.confidence,
		fix: gap.fix,
		where: gap.where,
		how: gap.how ?? null,
	};
}

function simpleScan(result: IDataObject): IDataObject {
	const audit = (result.audit ?? {}) as Record<string, IDataObject | undefined>;
	const answers = (result.stage1 ?? {}) as Record<string, IDataObject[] | undefined>;
	return {
		domain: result.domain,
		url: result.url,
		score: result.score ?? null,
		scoreLabel: result.score_label ?? null,
		seoScore: audit.seo?.score ?? null,
		geoScore: audit.geo?.score ?? null,
		authorityScore: audit.authority?.measured ? audit.authority.score : null,
		engines: (answers.per_engine ?? []).map(simpleEngine),
		competitors: (answers.competitors_cited ?? []).map(({ brand, count }) => ({
			name: brand,
			citations: count,
		})),
	};
}

function simpleEngine(engine: IDataObject): IDataObject {
	const count = (field: string) => Number(engine[field] ?? 0);
	const off = engine.mode === 'off' || engine.configured === false;
	const tested = off ? 0 : count('total') - count('errors') - count('pending');
	return {
		engine: engine.engine,
		// An engine that gave no answer has no count. That is not the same as zero.
		cited: tested > 0 ? count('cited') : null,
		tested,
		pending: off ? 0 : count('pending'),
	};
}

function simpleVisibility(data: IDataObject): IDataObject {
	const brand = data.brand as IDataObject;
	const score = data.score as IDataObject;
	const engines = data.engines as string[];
	const prompts = data.prompts as Array<{ prompt: string; cells: Record<string, IDataObject> }>;
	const wasTested = (cell: IDataObject) => cell.cited !== null;
	const enginesWhere = (
		cells: Record<string, IDataObject>,
		matches: (cell: IDataObject) => boolean,
	) => engines.filter((engine) => matches(cells[engine]));

	return {
		domain: brand.domain,
		brand: brand.name,
		score: score.value,
		scoreLabel: score.label,
		scoreNote: score.note,
		measuredAt: score.measuredAt,
		engines: engines.map((engine) => {
			const cells = prompts.map((row) => row.cells[engine]).filter(wasTested);
			return {
				engine,
				// An engine that gave no answer has no count. That is not the same as zero.
				cited: cells.length > 0 ? cells.filter((cell) => cell.cited === true).length : null,
				mentioned: cells.length > 0 ? cells.filter((cell) => cell.mentioned === true).length : null,
				tested: cells.length,
			};
		}),
		prompts: prompts.map(({ prompt, cells }) => ({
			prompt,
			citedBy: enginesWhere(cells, (cell) => cell.cited === true),
			mentionedBy: enginesWhere(cells, (cell) => cell.mentioned === true),
			testedBy: enginesWhere(cells, wasTested),
		})),
	};
}
