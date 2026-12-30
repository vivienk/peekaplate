import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { getDocumentProxy } from 'unpdf';
import { withOwnerMenuTransaction } from '../owner-menu';
import { isHtmlContentType, type SafeFetchResult, safeFetch } from '../retrieval/fetcher';
import { discoverMenuAssets } from '../retrieval/parser';
import { canonicalStringify } from '../review-command';
import {
  createIngestionJob,
  getIngestionJob,
  IngestionError,
  type MenuIngestionJobRow,
} from './repository';
import { readMenuUpload } from './upload';

export type MenuUpload = Awaited<ReturnType<typeof readMenuUpload>> & {
  provenance?: { originalUrl: string; finalUrl: string; retrievedAt: string };
};
export function validateUploadSelection(
  files: readonly Pick<MenuUpload, 'sourceType' | 'sourceHash'>[],
) {
  if (
    files.length < 1 ||
    files.length > 5 ||
    (files.some((file) => file.sourceType === 'pdf') && files.length !== 1)
  )
    throw new IngestionError('invalid_upload_selection', 400);
}
export async function validateMenuPdf(upload: MenuUpload) {
  if (upload.sourceType !== 'pdf') return;
  let document: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    document = await getDocumentProxy(upload.bytes.slice());
    if (document.numPages < 1 || document.numPages > 10)
      throw new IngestionError('pdf_page_limit', 400);
  } catch (error) {
    if (error instanceof IngestionError) throw error;
    throw new IngestionError('invalid_pdf', 400);
  } finally {
    await document?.loadingTask.destroy();
  }
}

/**
 * Select a single clearly named menu file without guessing between competing
 * menus, meal periods, languages or similarly relevant assets. The existing
 * safeFetch guard must validate every destination and redirect.
 */
export function selectUnambiguousMenuFile(links: readonly string[]): string | null {
  const candidates = [...new Set(links)].filter((link) => {
    try {
      return /\.(pdf|png|jpe?g)$/i.test(new URL(link).pathname);
    } catch {
      return false;
    }
  });
  if (candidates.length === 1) return candidates[0] ?? null;
  if (candidates.length === 0) return null;

  // Match a file's name only: /menu/catering.pdf is not evidence that the
  // catering PDF is the restaurant's main menu.
  const explicitlyNamed = candidates.filter((link) => {
    const encoded = new URL(link).pathname.split('/').pop() ?? '';
    let filename = encoded;
    try {
      filename = decodeURIComponent(encoded);
    } catch {
      // Malformed percent-encoding must not break the entire URL intake.
    }
    return /(?:^|[-_\s])menu(?:[-_\s.]|$)/i.test(filename);
  });
  return explicitlyNamed.length === 1 ? (explicitlyNamed[0] ?? null) : null;
}

function normalizeRemoteContentType(contentType: string, finalUrl: string): string {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/jpg') return 'image/jpeg';
  if (mime === 'application/octet-stream' || mime === '') {
    try {
      const pathname = new URL(finalUrl).pathname.toLowerCase();
      if (pathname.endsWith('.pdf')) return 'application/pdf';
      if (pathname.endsWith('.png')) return 'image/png';
      if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
    } catch {
      // Keep original contentType; readMenuUpload will reject if unsupported.
    }
  }
  return mime || 'application/octet-stream';
}

/**
 * Wraps safeFetch for menu URL intake, mapping SSRF and network/HTTP errors to
 * structured IngestionError codes instead of falling through as 503.
 */
export const MENU_URL_FETCH_BUDGET_MS = 20_000;

export async function safeFetchMenuSource(
  url: string,
  signal: AbortSignal,
): Promise<SafeFetchResult> {
  try {
    return await safeFetch(url, { signal });
  } catch (error: unknown) {
    if (error instanceof IngestionError) throw error;
    if (error instanceof Error && error.name === 'SecurityValidationError') {
      const code = (error as { code?: string }).code;
      if (code === 'INVALID_URL' || code === 'MISSING_HOSTNAME') {
        throw new IngestionError('invalid_source_url', 400, error.message);
      }
      if (code === 'DNS_LOOKUP_FAILED' || code === 'NO_DNS_RECORDS') {
        throw new IngestionError('url_fetch_failed', 422, error.message);
      }
      throw new IngestionError('ssrf_destination_prohibited', 400, error.message);
    }
    if (error instanceof Error && error.name === 'FetchError') {
      const { code, statusCode } = error as { code?: string; statusCode?: number };
      if (code === 'RESPONSE_TOO_LARGE') {
        throw new IngestionError('url_source_too_large', 413, error.message);
      }
      if (code === 'REQUEST_TIMEOUT') {
        throw new IngestionError('url_fetch_timeout', 504, error.message);
      }
      if (code === 'HTTP_ERROR' && (statusCode === 401 || statusCode === 403)) {
        throw new IngestionError('url_access_denied', 422, error.message);
      }
      throw new IngestionError('url_fetch_failed', 422, error.message);
    }
    throw error;
  }
}

export type ReachedMenuSource = {
  source: SafeFetchResult;
  fileUrls: string[] | null;
};

/** Resolves at most one HTML menu subpage. Both URL-intake paths share this result. */
export async function followMenuPage(
  source: SafeFetchResult,
  signal: AbortSignal,
): Promise<ReachedMenuSource> {
  if (!isHtmlContentType(source.contentType)) return { source, fileUrls: null };
  const assets = discoverMenuAssets(source.content, source.finalUrl);
  if (assets.fileUrls.length > 0 || assets.pageUrls.length !== 1)
    return { source, fileUrls: assets.fileUrls };

  const page = await safeFetchMenuSource(assets.pageUrls[0]!, signal);
  return {
    source: page,
    fileUrls: isHtmlContentType(page.contentType)
      ? discoverMenuAssets(page.content, page.finalUrl).fileUrls
      : null,
  };
}

export async function materializeMenuUrl(
  url: string,
  key: string,
  reachedSource?: ReachedMenuSource,
  signal = AbortSignal.timeout(MENU_URL_FETCH_BUDGET_MS),
): Promise<MenuUpload> {
  const reached =
    reachedSource ?? (await followMenuPage(await safeFetchMenuSource(url, signal), signal));
  let source = reached.source;
  if (reached.fileUrls !== null) {
    const selected = selectUnambiguousMenuFile(reached.fileUrls);
    if (!selected) throw new IngestionError('menu_file_link_required', 422);
    source = await safeFetchMenuSource(selected, signal);
  }
  const upload = await readMenuUpload(
    new Request(source.finalUrl, {
      method: 'POST',
      headers: {
        'Content-Type': normalizeRemoteContentType(source.contentType, source.finalUrl),
        'Idempotency-Key': key,
      },
      body: source.bytes as BodyInit,
    }),
  );
  await validateMenuPdf(upload);
  return {
    ...upload,
    provenance: { originalUrl: url, finalUrl: source.finalUrl, retrievedAt: source.retrievedAt },
  };
}

export async function createUploadGroup(
  client: Client,
  actor: string,
  venue: string,
  uploads: readonly (Pick<MenuUpload, 'sourceType' | 'sourceHash' | 'idempotencyKey'> &
    Pick<MenuUpload, 'provenance'>)[],
): Promise<{ id: string; jobs: MenuIngestionJobRow[] }> {
  validateUploadSelection(uploads);
  const key = uploads[0]!.idempotencyKey;
  const manifest = uploads.map((upload) => ({
    type: upload.sourceType,
    hash: upload.sourceHash,
    ...(upload.provenance
      ? { originalUrl: upload.provenance.originalUrl, finalUrl: upload.provenance.finalUrl }
      : {}),
  }));
  return withOwnerMenuTransaction(client, actor, venue, async () => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `upload-group:${venue}:${key}`,
    ]);
    const old = await client.query<{ id: string; manifest: unknown }>(
      'SELECT id,manifest FROM app_private.menu_upload_group WHERE tenant_id=$1 AND idempotency_key=$2',
      [venue, key],
    );
    const group = old.rows[0];
    if (group && canonicalStringify(group.manifest) !== canonicalStringify(manifest))
      throw new IngestionError('idempotency_conflict', 409);
    const id = group?.id ?? randomUUID();
    if (!group)
      await client.query(
        'INSERT INTO app_private.menu_upload_group(tenant_id,id,idempotency_key,manifest) VALUES($1,$2,$3,$4::jsonb)',
        [venue, id, key, JSON.stringify(manifest)],
      );
    const jobs: MenuIngestionJobRow[] = [];
    for (const [index, upload] of uploads.entries()) {
      const jobId = randomUUID();
      const job = await createIngestionJob(
        client,
        {
          id: jobId,
          tenantId: venue,
          sourceType: upload.sourceType,
          sourceHash: upload.sourceHash,
          sourceUrl: upload.provenance?.finalUrl ?? null,
          sourceStorageKey: `menu-ingestion/sources/${venue}/${jobId}/source`,
          idempotencyKey: `group:${id}:${index}`,
        },
        { inTransaction: true },
      );
      const updated = await client.query<MenuIngestionJobRow>(
        'UPDATE app_private.menu_ingestion_jobs SET source_uploaded=CASE WHEN upload_group_id IS NULL THEN false ELSE source_uploaded END, upload_group_id=$3,upload_index=$4,source_provenance=COALESCE(source_provenance,$5::jsonb) WHERE tenant_id=$1 AND id=$2 RETURNING *',
        [venue, job.id, id, index, upload.provenance ? JSON.stringify(upload.provenance) : null],
      );
      jobs.push(updated.rows[0]!);
    }
    return { id, jobs };
  });
}

export async function acceptUploadGroupFile(
  client: Client,
  actor: string,
  venue: string,
  groupId: string,
  index: number,
  upload: MenuUpload,
  put: (key: string, bytes: ArrayBuffer) => Promise<unknown>,
) {
  return withOwnerMenuTransaction(client, actor, venue, async () => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `upload-group-files:${venue}:${groupId}`,
    ]);
    const group = await client.query(
      'SELECT id FROM app_private.menu_upload_group WHERE tenant_id=$1 AND id=$2',
      [venue, groupId],
    );
    if (group.rowCount !== 1) throw new IngestionError('upload_group_not_found', 404);
    const jobs = await client.query<MenuIngestionJobRow>(
      'SELECT * FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND upload_group_id=$2 ORDER BY upload_index FOR UPDATE',
      [venue, groupId],
    );
    const job = jobs.rows.find((row) => row.upload_index === index);
    if (!job) throw new IngestionError('job_not_found', 404);
    if (
      job.source_type !== upload.sourceType ||
      job.source_hash !== upload.sourceHash ||
      job.source_storage_key !== `menu-ingestion/sources/${venue}/${job.id}/source`
    )
      throw new IngestionError('upload_scope_mismatch', 409);
    if (job.status === 'cancelled') throw new IngestionError('job_cancelled', 409);
    if (createHash('sha256').update(upload.bytes).digest('hex') !== job.source_hash)
      throw new IngestionError('upload_scope_mismatch', 409);
    if (job.status === 'queued' || !job.source_uploaded) {
      await put(job.source_storage_key, upload.bytes.buffer as ArrayBuffer);
      await client.query(
        'UPDATE app_private.menu_ingestion_jobs SET source_uploaded=true WHERE tenant_id=$1 AND id=$2',
        [venue, job.id],
      );
      job.source_uploaded = true;
    }
    const ready = jobs.rows.every((row) => row.source_uploaded || row.status === 'cancelled');
    return { id: groupId, jobs: jobs.rows, ready };
  });
}

export async function dispatchReadyUploadGroup(
  group: { ready: boolean; jobs: MenuIngestionJobRow[] },
  queue: { send(message: unknown): Promise<void> },
) {
  if (!group.ready) return;
  for (const job of group.jobs)
    if (job.status === 'queued' && job.source_uploaded)
      await queue.send({
        version: 1,
        tenantId: job.tenant_id,
        jobId: job.id,
        queuedAt: new Date().toISOString(),
      });
}

export async function readUploadGroup(
  client: Client,
  actor: string,
  venue: string,
  groupId: string,
) {
  return withOwnerMenuTransaction(client, actor, venue, async () => {
    const jobs = await client.query<MenuIngestionJobRow>(
      'SELECT * FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND upload_group_id=$2 ORDER BY upload_index',
      [venue, groupId],
    );
    return {
      id: groupId,
      jobs: jobs.rows,
      ready:
        jobs.rows.length > 0 &&
        jobs.rows.every((job) => job.source_uploaded || job.status === 'cancelled'),
    };
  });
}

export async function changeMenuJob(
  client: Client,
  actor: string,
  venue: string,
  jobId: string,
  commandId: string,
  action: 'cancel' | 'retry',
): Promise<MenuIngestionJobRow> {
  return withOwnerMenuTransaction(client, actor, venue, async () => {
    const hash = createHash('sha256')
      .update(JSON.stringify({ commandType: `menu.job.${action}.v1`, jobId }))
      .digest('hex');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `command:${venue}:${actor}:${commandId}`,
    ]);
    const receipt = await client.query<{ request_hash: string }>(
      'SELECT request_hash FROM app_private.es_command WHERE tenant_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [venue, actor, commandId],
    );
    if (receipt.rows[0] && receipt.rows[0].request_hash !== hash)
      throw new IngestionError('command_conflict', 409);
    const current = await client.query<MenuIngestionJobRow>(
      'SELECT * FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [venue, jobId],
    );
    const job = current.rows[0];
    if (!job) throw new IngestionError('job_not_found', 404);
    if (receipt.rows[0]) return job;
    if (action === 'cancel' && job.status === 'incomplete') {
      const saved = await client.query(
        'SELECT 1 FROM app_private.dish_drafts WHERE tenant_id=$1 AND job_id=$2 AND NOT preview_only LIMIT 1',
        [venue, jobId],
      );
      if (saved.rows.length > 0) throw new IngestionError('job_not_cancellable', 409);
    }
    if (action === 'retry' && !['failed', 'incomplete'].includes(job.status))
      throw new IngestionError('job_not_retryable', 409);
    if (
      action === 'cancel' &&
      !['queued', 'running', 'incomplete', 'cancelled'].includes(job.status)
    )
      throw new IngestionError('job_not_cancellable', 409);
    const changed = await client.query<MenuIngestionJobRow>(
      `UPDATE app_private.menu_ingestion_jobs SET status=$3,claim_token=NULL,locked_at=NULL,locked_by=NULL,lease_generation=lease_generation+1,
       finished_at=CASE WHEN $3='cancelled' THEN now() ELSE NULL END,
       max_attempts=CASE WHEN $3='queued' THEN GREATEST(max_attempts,attempt_count+3) ELSE max_attempts END
       WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [venue, jobId, action === 'cancel' ? 'cancelled' : 'queued'],
    );
    await client.query(
      `INSERT INTO app_private.es_command(id,tenant_id,actor_id,command_type,idempotency_key,payload,request_hash,result)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb)`,
      [
        randomUUID(),
        venue,
        actor,
        `menu.job.${action}.v1`,
        commandId,
        JSON.stringify({ jobId }),
        hash,
        JSON.stringify({ jobId, action }),
      ],
    );
    return changed.rows[0]!;
  });
}

export async function cancelUploadGroup(
  client: Client,
  actor: string,
  venue: string,
  groupId: string,
  commandId: string,
) {
  return withOwnerMenuTransaction(client, actor, venue, async () => {
    const hash = createHash('sha256')
      .update(JSON.stringify({ commandType: 'menu.group.cancel.v1', groupId }))
      .digest('hex');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `command:${venue}:${actor}:${commandId}`,
    ]);
    const receipt = await client.query<{ request_hash: string }>(
      'SELECT request_hash FROM app_private.es_command WHERE tenant_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [venue, actor, commandId],
    );
    if (receipt.rows[0] && receipt.rows[0].request_hash !== hash)
      throw new IngestionError('command_conflict', 409);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `upload-group-files:${venue}:${groupId}`,
    ]);
    const group = await client.query(
      'SELECT id FROM app_private.menu_upload_group WHERE tenant_id=$1 AND id=$2',
      [venue, groupId],
    );
    if (group.rowCount !== 1) throw new IngestionError('upload_group_not_found', 404);
    await client.query(
      'SELECT id FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND upload_group_id=$2 ORDER BY upload_index FOR UPDATE',
      [venue, groupId],
    );
    if (!receipt.rows[0]) {
      await client.query(
        `UPDATE app_private.menu_ingestion_jobs AS j SET status='cancelled',claim_token=NULL,locked_at=NULL,locked_by=NULL,lease_generation=lease_generation+1,finished_at=now()
        WHERE tenant_id=$1 AND upload_group_id=$2 AND status IN('queued','running','incomplete')
          AND (status <> 'incomplete' OR NOT EXISTS (
            SELECT 1 FROM app_private.dish_drafts d
            WHERE d.tenant_id=j.tenant_id AND d.job_id=j.id AND NOT d.preview_only
          ))`,
        [venue, groupId],
      );
      await client.query(
        `INSERT INTO app_private.es_command(id,tenant_id,actor_id,command_type,idempotency_key,payload,request_hash,result)
        VALUES($1,$2,$3,'menu.group.cancel.v1',$4,$5::jsonb,$6,$5::jsonb)`,
        [randomUUID(), venue, actor, commandId, JSON.stringify({ groupId }), hash],
      );
    }
    const jobs = await client.query<MenuIngestionJobRow>(
      'SELECT * FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND upload_group_id=$2 ORDER BY upload_index',
      [venue, groupId],
    );
    return { id: groupId, jobs: jobs.rows };
  });
}

export async function readMenuJob(client: Client, actor: string, venue: string, jobId: string) {
  return withOwnerMenuTransaction(client, actor, venue, () =>
    getIngestionJob(client, venue, jobId),
  );
}
