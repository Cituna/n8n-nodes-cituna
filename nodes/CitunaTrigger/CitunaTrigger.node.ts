import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { brandField, noScanYet, searchBrands, toDomain } from '../shared/brand';
import { assertReadable, citunaGet } from '../shared/request';

// Cituna re-scores a scan while late answers arrive, normally within minutes.
const LONGEST_WAIT_MS = 60 * 60 * 1000;

/** The brand being followed, and when the last scan already dealt with finished. */
interface Position {
	domain?: string;
	lastScanAt?: number;
}

export class CitunaTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Cituna Trigger',
		name: 'citunaTrigger',
		icon: { light: 'file:../../icons/cituna.svg', dark: 'file:../../icons/cituna.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Starts the workflow when Cituna finishes scanning a brand',
		defaults: {
			name: 'Cituna Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'citunaApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				options: [
					{
						name: 'Scan Finished',
						value: 'scanFinished',
						description: 'A scan of the brand has finished, whether scheduled or started by hand',
					},
				],
				default: 'scanFinished',
			},
			brandField,
		],
	};

	methods = {
		listSearch: { searchBrands },
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const domain = toDomain(this, this.getNodeParameter('brand', '', { extractValue: true }));
		const history = await citunaGet.call(this, `/history/${encodeURIComponent(domain)}`);
		// Oldest first. A report made for a prospect is not a scan of the brand.
		const scans = (history.scans as IDataObject[]).filter((scan) => scan.prospect !== true);
		for (const scan of scans) assertReadable(this, scan);
		const newest = scans[scans.length - 1];

		if (this.getMode() === 'manual') {
			if (!newest) throw noScanYet(this, domain);
			return [[{ json: finishedScan(newest, scans) }]];
		}

		const memory = this.getWorkflowStaticData('node') as Position;
		if (memory.domain !== domain) {
			// The first look at a brand only notes where it stands. n8n 2.50 forgets what the check it makes
			// at activation noted here, so a copy in the workflow's own data carries it to the next check.
			const starts = this.getWorkflowStaticData('global') as Record<
				string,
				Position & { replaces: string }
			>;
			const key = `cituna-${this.getNode().id}`;
			const replaces = `${memory.domain} ${memory.lastScanAt}`;
			if (starts[key]?.domain !== domain || starts[key].replaces !== replaces) {
				starts[key] = { domain, lastScanAt: newest ? finishedAt(newest) : 0, replaces };
			}
			memory.domain = domain;
			memory.lastScanAt = starts[key].lastScanAt;
		}

		const finished: IDataObject[] = [];
		for (const scan of scans) {
			if (finishedAt(scan) <= (memory.lastScanAt ?? 0)) continue;
			// Its score can still move, so this scan and any after it wait for a later poll.
			if (isCollecting(scan) && Date.now() - finishedAt(scan) < LONGEST_WAIT_MS) break;
			finished.push(scan);
		}
		if (finished.length === 0) return null;
		memory.lastScanAt = finishedAt(finished[finished.length - 1]);
		return [finished.map((scan) => ({ json: finishedScan(scan, scans) }))];
	}
}

function finishedAt(scan: IDataObject): number {
	return Date.parse(String(scan.createdAt));
}

function isCollecting(scan: IDataObject): boolean {
	return Array.isArray(scan.pending_keys) && scan.pending_keys.length > 0;
}

function finishedScan(scan: IDataObject, scans: IDataObject[]): IDataObject {
	const earlier = scans
		.filter((other) => finishedAt(other) < finishedAt(scan) && isComparable(other, scan))
		.pop();
	return {
		scanId: scan._id,
		domain: scan.domain,
		url: scan.url,
		score: scan.score ?? null,
		previousScore: earlier?.score ?? null,
		scoreChange: earlier ? Number(scan.score) - Number(earlier.score) : null,
		seoScore: scan.seo_score ?? null,
		geoScore: scan.geo_score ?? null,
		authorityScore: scan.authority_score ?? null,
		isPartial: !isComplete(scan),
		finishedAt: scan.createdAt,
	};
}

/** Cituna's own rule for a change it may report: both scans complete, and measured the same way. */
function isComparable(earlier: IDataObject, scan: IDataObject): boolean {
	return (
		isComplete(earlier) &&
		isComplete(scan) &&
		['scoringEpoch', 'promptSetHash', 'marketKey'].every(
			(key) =>
				(earlier[key] ?? null) === null ||
				(scan[key] ?? null) === null ||
				earlier[key] === scan[key],
		)
	);
}

function isComplete(scan: IDataObject): boolean {
	return (
		typeof scan.score === 'number' &&
		!scan.promptSlice &&
		scan.coverageShort !== true &&
		!scan.scanScope &&
		!isCollecting(scan)
	);
}
