import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';

function withNoindex(res: NextResponse): NextResponse {
  if (process.env.STAGING_NOINDEX === 'true') {
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname === '/login' ||
    pathname.startsWith('/api/auth/login') ||
    pathname.startsWith('/media/') ||
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon.ico')
  ) {
    return withNoindex(NextResponse.next());
  }

  try {
    const sessionToken = request.cookies.get('admin_session')?.value;

    if (!sessionToken) {
      if (pathname.startsWith('/api/')) {
        return withNoindex(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));
      }
      return withNoindex(NextResponse.redirect(new URL('/login', request.url)));
    }

    const db = createAdminClient();
    const { data: session, error: sessionError } = await db
      .from('admin_sessions')
      .select('id, token, expires_at, user_id')
      .eq('token', sessionToken)
      .gt('expires_at', new Date().toISOString())
      .single();

    if (sessionError || !session) {
      const resp = pathname.startsWith('/api/')
        ? NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        : NextResponse.redirect(new URL('/login', request.url));
      resp.cookies.delete('admin_session');
      return withNoindex(resp);
    }

    const { data: user, error: userError } = await db
      .from('admin_users')
      .select('id, is_active')
      .eq('id', session.user_id)
      .eq('is_active', true)
      .single();

    if (userError || !user) {
      await db.from('admin_sessions').delete().eq('token', sessionToken);
      const resp = pathname.startsWith('/api/')
        ? NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        : NextResponse.redirect(new URL('/login', request.url));
      resp.cookies.delete('admin_session');
      return withNoindex(resp);
    }

    return withNoindex(NextResponse.next());
  } catch (error) {
    console.error('Middleware error:', error);
    if (pathname.startsWith('/api/')) {
      return withNoindex(NextResponse.json({ error: 'Internal server error' }, { status: 500 }));
    }
    return withNoindex(NextResponse.redirect(new URL('/login', request.url)));
  }
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|media/).*)',
  ],
};
