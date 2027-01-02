import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/server';

export async function GET() {
  try {
    await requireAuth();
    const db = createAdminClient();
    const { error } = await db.from('admin_users').select('id').limit(1);
    return NextResponse.json({
      database: 'cloudflare-d1',
      mediaBackend: process.env.MEDIA_BACKEND || 'd1',
      canUseAdminClient: !error,
      message: error ? `D1 error: ${error.message}` : 'Cloudflare D1 is connected and ready.',
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
