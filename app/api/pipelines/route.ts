import { NextResponse } from 'next/server';
import { AccessError, sameOrigin, workspaceAccess } from '../../../server/auth';
import { savePipeline } from '../../../server/pipelines';
import { readBodyText } from '../../../server/request-body';

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const access = await workspaceAccess(request, true);
    if (access.role !== 'Admin') throw new AccessError('Only Admins can manage pipelines.', 403);
    const raw = await readBodyText(request, 16 * 1024, () => new AccessError('Pipeline settings are too large.', 413));
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw new AccessError('Provide valid pipeline settings.', 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AccessError('Provide valid pipeline settings.', 400);
    const pipeline = await savePipeline(access, body as Record<string, unknown>);
    return NextResponse.json({ pipeline });
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Pipeline configuration failed', error);
    return NextResponse.json({ error: 'Could not save the pipeline.' }, { status: 503 });
  }
}
